import { getDatabase, closeDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';
import { UsageRepository } from '../database/usage.repository.js';
import { ProcessService } from '../services/process.service.js';
import { UsageService } from '../services/usage.service.js';
import { MonitorService } from '../services/monitor.service.js';
import { SingletonService } from '../services/singleton.service.js';
import { Logger } from '../utils/logger.js';
import { SystemClock } from '../core/clock.js';

export async function handleStartCommand(): Promise<void> {
  const singleton = new SingletonService();
  const acquireResult = singleton.acquire();

  if (!acquireResult.acquired) {
    console.error(`\n[AppLimiter] ✗ Error: ${acquireResult.error}`);
    console.error('[AppLimiter] Only one monitor instance can run at a time to prevent duplicate time counting.');
    console.error('Use "app-limit monitor-status" to inspect or "app-limit stop" to stop the running instance.\n');
    process.exit(1);
  }

  const logger = new Logger();

  // Register clean exit handlers
  let isShuttingDown = false;
  const shutdown = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    logger.info('\n[AppLimiter] Stopping monitor and flushing status...');
    try {
      monitorService.stop();
    } catch {
      // Ignore
    }
    try {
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

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', () => {
    try {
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
    const clock = new SystemClock();
    const usageService = new UsageService(usageRepo, clock);
    monitorService = new MonitorService({
      appRepo,
      usageService,
      processAdapter: processService,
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
      '[AppLimiter] WARNING: apps that reach their limit are FORCE-CLOSED (taskkill /F). Unsaved work will be lost.'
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


