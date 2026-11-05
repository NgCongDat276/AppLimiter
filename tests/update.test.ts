import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseInstance } from 'better-sqlite3';
import { initDatabase } from '../src/database/connection.js';
import { AppRepository } from '../src/database/app.repository.js';

describe('AppRepository.update (FR-14)', () => {
  let db: DatabaseInstance;
  let appRepo: AppRepository;

  beforeEach(() => {
    db = initDatabase(':memory:');
    appRepo = new AppRepository(db);
  });

  afterEach(() => {
    if (db && db.open) {
      db.close();
    }
  });

  it('updates limit_seconds and lock_seconds without creating new app', () => {
    const original = appRepo.add('chrome.exe', 3600, 14400);

    const updated = appRepo.update('chrome.exe', { limitSeconds: 2700, lockSeconds: 7200 });
    expect(updated).not.toBeNull();
    expect(updated?.id).toBe(original.id);
    expect(updated?.limitSeconds).toBe(2700);
    expect(updated?.lockSeconds).toBe(7200);
    expect(updated?.enabled).toBe(true);

    const list = appRepo.list();
    expect(list).toHaveLength(1);
  });

  it('toggles enabled state', () => {
    appRepo.add('notepad.exe', 1800, 3600);

    const disabled = appRepo.update('notepad.exe', { enabled: false });
    expect(disabled?.enabled).toBe(false);

    const enabled = appRepo.update('notepad.exe', { enabled: true });
    expect(enabled?.enabled).toBe(true);
  });

  it('returns null when updating non-existent app', () => {
    const res = appRepo.update('unknown.exe', { limitSeconds: 1000 });
    expect(res).toBeNull();
  });
});
