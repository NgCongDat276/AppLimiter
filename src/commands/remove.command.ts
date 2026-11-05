import { getDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';

export function handleRemoveCommand(processName: string): void {
  try {
    const db = getDatabase();
    const appRepo = new AppRepository(db);

    const normalized = AppRepository.normalizeProcessName(processName);
    const removed = appRepo.remove(normalized);

    if (removed) {
      console.log(`✓ Successfully removed "${normalized}" from monitoring.`);
    } else {
      console.error(`✗ Application "${normalized}" is not in the monitoring list.`);
      process.exit(1);
    }
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
