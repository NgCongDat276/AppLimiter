import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDatabase, closeDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';
import { UsageRepository } from '../database/usage.repository.js';
import { ProcessService } from '../services/process.service.js';
import { NotificationService } from '../services/notification.service.js';
import { UsageService } from '../services/usage.service.js';
import { MonitorService } from '../services/monitor.service.js';
import { SingletonService } from '../services/singleton.service.js';
import { Logger } from '../utils/logger.js';
import { SystemClock } from '../core/clock.js';

export interface StartCommandOptions {
  background?: boolean;
}

export async function handleStartCommand(options: StartCommandOptions = {}): Promise<void> {
  const singleton = new SingletonService();

  if (options.background) {
    const status = singleton.getStatus();
    if (status.isRunning && status.lockInfo) {
      console.log(`[AppLimiter] Monitor is already running in background (PID: ${status.lockInfo.pid}).`);
      return;
    }

    const cliPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../cli.js'
    );

    const child = spawn(process.execPath, [cliPath, 'start'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();

    // Give it a brief moment to start and acquire lock
    await new Promise((resolve) => setTimeout(resolve, 600));

    const updatedStatus = singleton.getStatus();
    if (updatedStatus.isRunning && updatedStatus.lockInfo) {
      console.log(`✓ Monitor started in background (PID: ${updatedStatus.lockInfo.pid}).`);
    } else {
      console.log('✓ Monitor process launched in background.');
    }
    console.log('  Use "app-limit monitor-status" to inspect.');
    console.log('  Use "app-limit stop" to stop.');
    return;
  }

  const acquireResult = singleton.acquire();

  if (!acquireResult.acquired) {
    console.error(`\n[AppLimiter] ✗ Error: ${acquireResult.error}`);
    console.error('[AppLimiter] Only one monitor instance can run at a time to prevent duplicate time counting.');
    console.error('Use "app-limit monitor-status" to inspect or "app-limit stop" to stop the running instance.\n');
    process.exit(1);
  }

  // Clean any leftover stop signal file from previous runs
  singleton.clearStopSignal();

  const logger = new Logger();

  // Register clean exit handlers
  let isShuttingDown = false;
  let stopCheckTimer: NodeJS.Timeout | null = null;
  let stopWatcher: fs.FSWatcher | null = null;

  const shutdown = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    if (stopCheckTimer) {
      clearInterval(stopCheckTimer);
      stopCheckTimer = null;
    }
    if (stopWatcher) {
      try {
        stopWatcher.close();
      } catch {
        // Ignore
      }
      stopWatcher = null;
    }

    logger.info('\n[AppLimiter] Stopping monitor and flushing status...');
    if (monitorService) {
      try {
        monitorService.stop();
      } catch {
        // Ignore
      }
    }
    try {
      singleton.clearStopSignal();
      singleton.release();
    } catch {
      // Ignore
    }
    try {
      closeDatabase();
    } catch {
      // Ignore
    }
    logger.info('[AppLimiter] Monitor stopped cleanly.');
    process.exit(0);
  };

  // Poll for graceful stop-signal file (e.g. sent by "app-limit stop")
  stopCheckTimer = setInterval(() => {
    if (singleton.hasStopSignal(process.pid)) {
      shutdown();
    }
  }, 500);
  stopCheckTimer.unref();

  // Watch lock directory for immediate response when stop-signal file is created
  try {
    const lockDir = path.dirname(singleton.getLockFilePath());
    if (fs.existsSync(lockDir)) {
      stopWatcher = fs.watch(lockDir, (_eventType, filename) => {
        if (filename && filename.includes('monitor.stop')) {
          if (singleton.hasStopSignal(process.pid)) {
            shutdown();
          }
        }
      });
      stopWatcher.unref();
    }
  } catch {
    // Polling interval acts as reliable fallback
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', () => {
    try {
      singleton.clearStopSignal();
      singleton.release();
    } catch {
      // Ignore
    }
  });

  let monitorService!: MonitorService;
  try {
    const db = getDatabase();
    const appRepo = new AppRepository(db);
    const usageRepo = new UsageRepository(db);
    const processService = new ProcessService();
    const notificationService = new NotificationService();
    const clock = new SystemClock();
    const usageService = new UsageService(usageRepo, clock);
    monitorService = new MonitorService({
      appRepo,
      usageService,
      processAdapter: processService,
      notificationAdapter: notificationService,
      clock,
      logger,
    });

    const apps = appRepo.list().filter((a) => a.enabled);

    if (apps.length === 0) {
      console.log('No active applications configured to monitor.');
      console.log('Use "app-limit add <processName> --limit <duration> --lock <duration>" to add one.');
      singleton.release();
      return;
    }

    logger.info(`[AppLimiter] Starting monitor (PID: ${process.pid}) for ${apps.length} application(s)...`);
    logger.info(`[AppLimiter] Monitored: ${apps.map((a) => a.processName).join(', ')}`);
    logger.info(
      '[AppLimiter] Notice: apps receive warning notifications (5m, 1m) and a graceful close request (5s) before force-kill.'
    );
    logger.info(`[AppLimiter] Log file: ${logger.getLogFilePath()}`);
    logger.info('[AppLimiter] Running in foreground. Press Ctrl+C to stop.\n');

    monitorService.start();
  } catch (err: unknown) {
    singleton.release();
    logger.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}


