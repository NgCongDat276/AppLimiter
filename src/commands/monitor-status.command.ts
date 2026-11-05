import { SingletonService } from '../services/singleton.service.js';
import { Logger } from '../utils/logger.js';
import { formatDuration } from '../core/duration.js';

export function handleMonitorStatusCommand(): void {
  try {
    const singleton = new SingletonService();
    const logger = new Logger();
    const status = singleton.getStatus();

    console.log('');
    console.log('AppLimiter Monitor Service Status');
    console.log('---------------------------------');

    if (status.isRunning && status.lockInfo) {
      console.log(`Status:    RUNNING`);
      console.log(`PID:       ${status.lockInfo.pid}`);
      console.log(`Started:   ${new Date(status.lockInfo.startedAt).toLocaleString()} (${status.lockInfo.startedAtIso})`);
      console.log(`Uptime:    ${formatDuration(status.uptimeSeconds ?? 0)}`);
    } else {
      console.log(`Status:    STOPPED`);
      if (status.lockInfo) {
        console.log(`Note:      Previous process (PID: ${status.lockInfo.pid}) exited or crashed.`);
      }
    }

    console.log(`Lock File: ${singleton.getLockFilePath()}`);
    console.log(`Log File:  ${logger.getLogFilePath()}`);
    console.log('');
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
