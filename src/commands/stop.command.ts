import { SingletonService } from '../services/singleton.service.js';

export async function handleStopCommand(): Promise<void> {
  try {
    const singleton = new SingletonService();
    const status = singleton.getStatus();

    if (!status.isRunning || !status.lockInfo) {
      // Clean up any stale lock if present
      await singleton.stopRunningInstance();

      // Fallback 1: Find orphaned monitor processes via OS process list
      const orphanPids = singleton.findRunningMonitorPids();
      if (orphanPids.length > 0) {
        let allStopped = true;
        for (const orphanPid of orphanPids) {
          console.log(
            `[AppLimiter] Lock file missing, but found running monitor process (PID: ${orphanPid}). Stopping...`
          );
          const res = await singleton.stopPid(orphanPid, 4000);
          if (res.stopped) {
            console.log(`✓ Monitor (PID: ${orphanPid}) has been stopped.`);
          } else {
            console.error(`✗ Could not stop monitor (PID: ${orphanPid}): ${res.error}`);
            allStopped = false;
          }
        }
        if (!allStopped) {
          process.exit(1);
        }
        return;
      }

      // Fallback 2: Broadcast stop signal (pid: 0) in case an elevated monitor process
      // is running with a hidden command line
      const stoppedViaSignal = await singleton.stopViaBroadcastSignal(1500);
      if (stoppedViaSignal) {
        console.log('✓ Monitor has been stopped.');
        return;
      }

      console.log('Monitor is not currently running.');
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
