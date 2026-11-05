import { formatDuration } from '../core/duration.js';
import { getDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';

export function handleListCommand(): void {
  try {
    const db = getDatabase();
    const appRepo = new AppRepository(db);

    const apps = appRepo.list();

    if (apps.length === 0) {
      console.log('No applications configured yet.');
      console.log('Use "app-limit add <processName> --limit <duration> --lock <duration>" to add one.');
      return;
    }

    console.log('');
    console.log(
      'App'.padEnd(20) +
      'Limit'.padEnd(12) +
      'Lock'.padEnd(12) +
      'Enabled'.padEnd(10) +
      'Created'
    );
    console.log('-'.repeat(65));

    for (const app of apps) {
      const name = app.processName.padEnd(20);
      const limit = formatDuration(app.limitSeconds).padEnd(12);
      const lock = formatDuration(app.lockSeconds).padEnd(12);
      const enabled = (app.enabled ? 'Yes' : 'No').padEnd(10);
      const created = app.createdAt;

      console.log(`${name}${limit}${lock}${enabled}${created}`);
    }
    console.log('');
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
