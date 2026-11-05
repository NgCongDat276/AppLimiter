import { formatDuration } from '../core/duration.js';
import { getDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';
import { UsageRepository } from '../database/usage.repository.js';
import { ProcessService } from '../services/process.service.js';
import { UsageService } from '../services/usage.service.js';
import { SystemClock } from '../core/clock.js';
import type { AppConfig } from '../core/types.js';

export async function handleStatusCommand(processName?: string): Promise<void> {
  try {
    const db = getDatabase();
    const appRepo = new AppRepository(db);
    const usageRepo = new UsageRepository(db);
    const processService = new ProcessService();
    const clock = new SystemClock();
    const usageService = new UsageService(usageRepo, clock);

    if (processName) {
      const normalized = AppRepository.normalizeProcessName(processName);
      const app = appRepo.findByProcessName(normalized);
      if (!app) {
        console.error(`✗ Application "${normalized}" is not in the monitoring list.`);
        process.exit(1);
      }

      const isRunning = await processService.isRunning(app.processName);
      const info = usageService.getStatusInfo(app, isRunning);

      const usedSeconds = info.usage?.usedSeconds ?? 0;
      const pct = Math.min(100, Math.round((usedSeconds / app.limitSeconds) * 100));

      console.log('');
      console.log(`Status Details: ${app.processName}`);
      console.log('----------------------------------------------------');
      console.log(`Status:           ${info.status}`);
      console.log(`Process Detected: ${isRunning ? 'Yes (running)' : 'No (closed/inactive)'}`);
      console.log(`Today's Usage:    ${formatDuration(usedSeconds)} / ${formatDuration(app.limitSeconds)} (${pct}%)`);
      console.log(`Remaining Usage:  ${formatDuration(info.remainingUsageSeconds)}`);
      console.log(`Lock Duration:    ${formatDuration(app.lockSeconds)}`);

      if (info.status === 'LOCKED' && info.usage?.lockedUntilMs) {
        const lockUntilDate = new Date(info.usage.lockedUntilMs).toLocaleString();
        console.log(`Locked Until:     ${lockUntilDate} (${formatDuration(info.remainingLockSeconds)} remaining)`);
      } else {
        console.log('Locked Until:     None (available)');
      }

      console.log(`Monitoring:       ${app.enabled ? 'Enabled' : 'Disabled'}`);
      console.log(`Configured At:    ${app.createdAt}`);
      console.log('');
      return;
    }

    const apps = appRepo.list();
    if (apps.length === 0) {
      console.log('No applications configured yet.');
      console.log('Use "app-limit add <processName> --limit <duration> --lock <duration>" to add one.');
      return;
    }

    // Get current process snapshot from OS
    const snapshot = await processService.getSnapshot();

    console.log('');
    console.log(
      'App'.padEnd(20) +
      'Used'.padEnd(12) +
      'Limit'.padEnd(12) +
      'Lock'.padEnd(12) +
      'Status'.padEnd(14) +
      'Remaining'
    );
    console.log('-'.repeat(74));

    for (const app of apps) {
      const isRunning = snapshot.runningNames.has(app.processName);
      const info = usageService.getStatusInfo(app, isRunning);

      const nameCol = info.config.processName.padEnd(20);
      const usedCol = formatDuration(info.usage?.usedSeconds ?? 0).padEnd(12);
      const limitCol = formatDuration(info.config.limitSeconds).padEnd(12);
      const lockCol = formatDuration(info.config.lockSeconds).padEnd(12);
      const statusCol = (app.enabled ? info.status : 'DISABLED').padEnd(14);

      let remainingText = '';
      if (!app.enabled) {
        remainingText = 'Disabled';
      } else if (info.status === 'LOCKED') {
        remainingText = `${formatDuration(info.remainingLockSeconds)} lock`;
      } else if (info.remainingUsageSeconds > 0) {
        remainingText = `${formatDuration(info.remainingUsageSeconds)} usage`;
      } else {
        remainingText = 'Limit reached';
      }

      console.log(`${nameCol}${usedCol}${limitCol}${lockCol}${statusCol}${remainingText}`);
    }
    console.log('');
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
