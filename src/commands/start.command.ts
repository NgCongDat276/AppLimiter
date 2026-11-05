import { getDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';
import { UsageRepository } from '../database/usage.repository.js';
import { ProcessService } from '../services/process.service.js';
import { UsageService } from '../services/usage.service.js';
import { MonitorService } from '../services/monitor.service.js';
import { SystemClock } from '../core/clock.js';

export async function handleStartCommand(): Promise<void> {
  try {
    const db = getDatabase();
    const appRepo = new AppRepository(db);
    const usageRepo = new UsageRepository(db);
    const processService = new ProcessService();
    const clock = new SystemClock();
    const usageService = new UsageService(usageRepo, clock);
    const monitorService = new MonitorService({
      appRepo,
      usageService,
      processAdapter: processService,
      clock,
    });

    const apps = appRepo.list().filter((a) => a.enabled);

    if (apps.length === 0) {
      console.log('No active applications configured to monitor.');
      console.log('Use "app-limit add <processName> --limit <duration> --lock <duration>" to add one.');
      return;
    }

    console.log(`[AppLimiter] Starting monitor for ${apps.length} application(s)...`);
    console.log(`[AppLimiter] Monitored: ${apps.map((a) => a.processName).join(', ')}`);
    console.log(
      '[AppLimiter] WARNING: apps that reach their limit are FORCE-CLOSED (taskkill /F). Unsaved work will be lost.'
    );
    console.log('[AppLimiter] Running in foreground. Press Ctrl+C to stop.\n');

    monitorService.start();

    const shutdown = () => {
      console.log('\n[AppLimiter] Stopping monitor and flushing status...');
      monitorService.stop();
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}

