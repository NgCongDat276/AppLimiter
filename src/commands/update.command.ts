import { parseDuration, formatDuration } from '../core/duration.js';
import { getDatabase } from '../database/connection.js';
import { AppRepository } from '../database/app.repository.js';

export interface UpdateOptions {
  limit?: string;
  lock?: string;
  enable?: boolean;
  disable?: boolean;
}

export function handleUpdateCommand(processName: string, options: UpdateOptions): void {
  try {
    if (options.enable && options.disable) {
      console.error('✗ Cannot specify both --enable and --disable.');
      process.exit(1);
    }

    if (!options.limit && !options.lock && !options.enable && !options.disable) {
      console.error('✗ Please specify at least one option to update: --limit, --lock, --enable, or --disable.');
      process.exit(1);
    }

    let limitSeconds: number | undefined;
    let lockSeconds: number | undefined;
    let enabled: boolean | undefined;

    if (options.limit) {
      limitSeconds = parseDuration(options.limit);
    }
    if (options.lock) {
      lockSeconds = parseDuration(options.lock);
    }
    if (options.enable) {
      enabled = true;
    } else if (options.disable) {
      enabled = false;
    }

    const db = getDatabase();
    const appRepo = new AppRepository(db);

    const normalized = AppRepository.normalizeProcessName(processName);
    const existing = appRepo.findByProcessName(normalized);
    if (!existing) {
      console.error(`✗ Application "${normalized}" is not in the monitoring list.`);
      process.exit(1);
    }

    const updated = appRepo.update(normalized, { limitSeconds, lockSeconds, enabled });
    if (!updated) {
      console.error(`✗ Failed to update application "${normalized}".`);
      process.exit(1);
    }

    console.log(`✓ Successfully updated "${updated.processName}":`);
    console.log(`  Limit:   ${formatDuration(updated.limitSeconds)}`);
    console.log(`  Lock:    ${formatDuration(updated.lockSeconds)}`);
    console.log(`  Enabled: ${updated.enabled ? 'Yes' : 'No'}`);
    console.log('  Note: If the app is currently LOCKED, new limits will take effect in the next usage cycle.');
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
