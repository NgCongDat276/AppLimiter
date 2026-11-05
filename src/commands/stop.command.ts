import { SingletonService } from '../services/singleton.service.js';

export async function handleStopCommand(): Promise<void> {
  try {
    const singleton = new SingletonService();
    const status = singleton.getStatus();

    if (!status.isRunning || !status.lockInfo) {
      console.log('Monitor is not currently running.');
      // Clean up any stale lock if present
      singleton.stopRunningInstance();
      return;
    }

    const pid = status.lockInfo.pid;
    console.log(`[AppLimiter] Stopping monitor process (PID: ${pid})...`);

    const result = await singleton.stopRunningInstance(4000);
    if (result.stopped) {
      console.log(`✓ Monitor (PID: ${pid}) has been stopped.`);
    } else {
      console.error(`✗ Could not stop monitor: ${result.error}`);
      process.exit(1);
    }
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
