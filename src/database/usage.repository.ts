import type { Database as DatabaseInstance } from 'better-sqlite3';
import type { AppUsage } from '../core/types.js';

interface UsageRow {
  app_id: number;
  usage_date: string;
  used_seconds: number;
  locked_until_ms: number | null;
  updated_at_ms: number;
}

export class UsageRepository {
  constructor(private db: DatabaseInstance) {}

  private mapRow(row: UsageRow): AppUsage {
    return {
      appId: row.app_id,
      usageDate: row.usage_date,
      usedSeconds: row.used_seconds,
      lockedUntilMs: row.locked_until_ms,
      updatedAtMs: row.updated_at_ms,
    };
  }

  public getUsage(appId: number): AppUsage | null {
    const stmt = this.db.prepare(`
      SELECT app_id, usage_date, used_seconds, locked_until_ms, updated_at_ms
      FROM app_usage
      WHERE app_id = ?
      LIMIT 1
    `);

    const row = stmt.get(appId) as UsageRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public getAllCurrentUsages(): AppUsage[] {
    const stmt = this.db.prepare(`
      SELECT app_id, usage_date, used_seconds, locked_until_ms, updated_at_ms
      FROM app_usage
    `);

    const rows = stmt.all() as UsageRow[];
    return rows.map((r) => this.mapRow(r));
  }

  /**
   * Returns usage for the app today.
   * If no record exists, creates one with 0s used.
   * If existing record has a different date, resets usedSeconds to 0 and unlocks (per Midnight rule).
   */
  public getOrCreateTodayUsage(appId: number, todayDate: string, nowMs = Date.now()): AppUsage {
    const existing = this.getUsage(appId);

    if (!existing) {
      const insertStmt = this.db.prepare(`
        INSERT INTO app_usage (app_id, usage_date, used_seconds, locked_until_ms, updated_at_ms)
        VALUES (?, ?, 0, NULL, ?)
      `);
      insertStmt.run(appId, todayDate, nowMs);

      return {
        appId,
        usageDate: todayDate,
        usedSeconds: 0,
        lockedUntilMs: null,
        updatedAtMs: nowMs,
      };
    }

    // If day changed, reset according to plan rule:
    // "reset toàn bộ trạng thái sử dụng và khóa khi sang ngày mới"
    if (existing.usageDate !== todayDate) {
      const updateStmt = this.db.prepare(`
        UPDATE app_usage
        SET usage_date = ?, used_seconds = 0, locked_until_ms = NULL, updated_at_ms = ?
        WHERE app_id = ?
      `);
      updateStmt.run(todayDate, nowMs, appId);

      return {
        appId,
        usageDate: todayDate,
        usedSeconds: 0,
        lockedUntilMs: null,
        updatedAtMs: nowMs,
      };
    }

    return existing;
  }

  public updateUsage(
    appId: number,
    usedSeconds: number,
    lockedUntilMs: number | null,
    todayDate: string,
    nowMs = Date.now()
  ): void {
    const stmt = this.db.prepare(`
      INSERT INTO app_usage (app_id, usage_date, used_seconds, locked_until_ms, updated_at_ms)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(app_id) DO UPDATE SET
        usage_date = excluded.usage_date,
        used_seconds = excluded.used_seconds,
        locked_until_ms = excluded.locked_until_ms,
        updated_at_ms = excluded.updated_at_ms
    `);

    stmt.run(appId, todayDate, usedSeconds, lockedUntilMs, nowMs);
  }

  public resetAllForNewDay(todayDate: string, nowMs = Date.now()): void {
    const stmt = this.db.prepare(`
      UPDATE app_usage
      SET usage_date = ?, used_seconds = 0, locked_until_ms = NULL, updated_at_ms = ?
    `);
    stmt.run(todayDate, nowMs);
  }

  /**
   * Startup/day-change cleanup in a single transaction (plan 7.2):
   * - rows from any other day are reset (usage = 0, lock cleared), apps config untouched;
   * - orphan rows whose app no longer exists are deleted.
   * Returns how many rows were reset / deleted.
   */
  public resetStaleUsage(todayDate: string, nowMs = Date.now()): { reset: number; deleted: number } {
    const resetStmt = this.db.prepare(`
      UPDATE app_usage
      SET usage_date = ?, used_seconds = 0, locked_until_ms = NULL, updated_at_ms = ?
      WHERE usage_date <> ?
    `);
    const deleteOrphansStmt = this.db.prepare(`
      DELETE FROM app_usage
      WHERE app_id NOT IN (SELECT id FROM apps)
    `);

    const run = this.db.transaction(() => {
      const deleted = deleteOrphansStmt.run().changes;
      const reset = resetStmt.run(todayDate, nowMs, todayDate).changes;
      return { reset, deleted };
    });

    return run();
  }
}
