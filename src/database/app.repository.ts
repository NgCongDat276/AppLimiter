import type { Database as DatabaseInstance } from 'better-sqlite3';
import type { AppConfig } from '../core/types.js';

interface AppRow {
  id: number;
  process_name: string;
  limit_seconds: number;
  lock_seconds: number;
  enabled: number;
  created_at: string;
}

export class AppRepository {
  constructor(private db: DatabaseInstance) {}

  public static normalizeProcessName(name: string): string {
    const trimmed = name.trim().toLowerCase();
    if (!trimmed) {
      throw new Error('Process name cannot be empty.');
    }
    return trimmed.endsWith('.exe') ? trimmed : `${trimmed}.exe`;
  }

  private mapRow(row: AppRow): AppConfig {
    return {
      id: row.id,
      processName: row.process_name,
      limitSeconds: row.limit_seconds,
      lockSeconds: row.lock_seconds,
      enabled: Boolean(row.enabled),
      createdAt: row.created_at,
    };
  }

  public add(processName: string, limitSeconds: number, lockSeconds: number): AppConfig {
    const normalized = AppRepository.normalizeProcessName(processName);

    if (limitSeconds <= 0) {
      throw new Error('limitSeconds must be greater than 0.');
    }
    if (lockSeconds <= 0) {
      throw new Error('lockSeconds must be greater than 0.');
    }

    const existing = this.findByProcessName(normalized);
    if (existing) {
      throw new Error(`Application "${normalized}" is already in the monitoring list.`);
    }

    const stmt = this.db.prepare(`
      INSERT INTO apps (process_name, limit_seconds, lock_seconds, enabled, created_at)
      VALUES (?, ?, ?, 1, datetime('now', 'localtime'))
    `);

    const result = stmt.run(normalized, limitSeconds, lockSeconds);
    const created = this.findById(Number(result.lastInsertRowid));
    if (!created) {
      throw new Error(`Failed to retrieve newly created application "${normalized}".`);
    }
    return created;
  }

  public list(): AppConfig[] {
    const stmt = this.db.prepare(`
      SELECT id, process_name, limit_seconds, lock_seconds, enabled, created_at
      FROM apps
      ORDER BY id ASC
    `);

    const rows = stmt.all() as AppRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public findByProcessName(processName: string): AppConfig | null {
    const normalized = AppRepository.normalizeProcessName(processName);
    const stmt = this.db.prepare(`
      SELECT id, process_name, limit_seconds, lock_seconds, enabled, created_at
      FROM apps
      WHERE process_name = ? COLLATE NOCASE
      LIMIT 1
    `);

    const row = stmt.get(normalized) as AppRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public findById(id: number): AppConfig | null {
    const stmt = this.db.prepare(`
      SELECT id, process_name, limit_seconds, lock_seconds, enabled, created_at
      FROM apps
      WHERE id = ?
      LIMIT 1
    `);

    const row = stmt.get(id) as AppRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public remove(processName: string): boolean {
    const normalized = AppRepository.normalizeProcessName(processName);
    const stmt = this.db.prepare(`
      DELETE FROM apps
      WHERE process_name = ? COLLATE NOCASE
    `);

    const result = stmt.run(normalized);
    return result.changes > 0;
  }

  public update(
    processName: string,
    updates: { limitSeconds?: number; lockSeconds?: number; enabled?: boolean }
  ): AppConfig | null {
    const existing = this.findByProcessName(processName);
    if (!existing) {
      return null;
    }

    const newLimit = updates.limitSeconds ?? existing.limitSeconds;
    const newLock = updates.lockSeconds ?? existing.lockSeconds;
    const newEnabled = updates.enabled !== undefined ? (updates.enabled ? 1 : 0) : existing.enabled ? 1 : 0;

    const stmt = this.db.prepare(`
      UPDATE apps
      SET limit_seconds = ?, lock_seconds = ?, enabled = ?
      WHERE id = ?
    `);

    stmt.run(newLimit, newLock, newEnabled, existing.id);
    return this.findById(existing.id);
  }
}
