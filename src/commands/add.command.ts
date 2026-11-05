import { parseDuration, formatDuration } from '../core/duration.js';
import { getDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';

export function handleAddCommand(
  processName: string,
  options: { limit: string; lock: string }
): void {
  try {
    const limitSeconds = parseDuration(options.limit);
    const lockSeconds = parseDuration(options.lock);

    const db = getDatabase();
    const appRepo = new AppRepository(db);

    const app = appRepo.add(processName, limitSeconds, lockSeconds);

    console.log(
      `✓ Successfully added "${app.processName}" (Limit: ${formatDuration(app.limitSeconds)}, Lock: ${formatDuration(app.lockSeconds)})`
    );
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
