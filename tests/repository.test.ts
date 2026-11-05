import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseInstance } from 'better-sqlite3';
import { initDatabase } from '../src/database/connection.js';
import { AppRepository } from '../src/database/app.repository.js';
import { UsageRepository } from '../src/database/usage.repository.js';

describe('AppRepository & UsageRepository', () => {
  let db: DatabaseInstance;
  let appRepo: AppRepository;
  let usageRepo: UsageRepository;

  beforeEach(() => {
    db = initDatabase(':memory:');
    appRepo = new AppRepository(db);
    usageRepo = new UsageRepository(db);
  });

  afterEach(() => {
    if (db && db.open) {
      db.close();
    }
  });

  describe('AppRepository', () => {
    it('adds an app and normalizes process name', () => {
      const app = appRepo.add('chrome', 3600, 14400);
      expect(app.id).toBeGreaterThan(0);
      expect(app.processName).toBe('chrome.exe');
      expect(app.limitSeconds).toBe(3600);
      expect(app.lockSeconds).toBe(14400);
      expect(app.enabled).toBe(true);

      expect(app.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const expectedDatePrefix = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      expect(app.createdAt.startsWith(expectedDatePrefix)).toBe(true);
    });

    it('rejects duplicate app names (case-insensitive)', () => {
      appRepo.add('Discord.exe', 7200, 10800);
      expect(() => {
        appRepo.add('discord.exe', 7200, 10800);
      }).toThrow('already in the monitoring list');
    });

    it('lists all monitored apps', () => {
      appRepo.add('chrome.exe', 3600, 14400);
      appRepo.add('notepad.exe', 1800, 3600);

      const list = appRepo.list();
      expect(list).toHaveLength(2);
      expect(list.map((a) => a.processName)).toEqual(['chrome.exe', 'notepad.exe']);
    });

    it('removes an app and deletes cascaded usage', () => {
      const app = appRepo.add('chrome.exe', 3600, 14400);
      usageRepo.getOrCreateTodayUsage(app.id, '2026-10-24');

      expect(usageRepo.getUsage(app.id)).not.toBeNull();

      const removed = appRepo.remove('chrome.exe');
      expect(removed).toBe(true);
      expect(appRepo.findByProcessName('chrome.exe')).toBeNull();

      // Foreign key CASCADE should remove usage row
      expect(usageRepo.getUsage(app.id)).toBeNull();
    });

    it('returns false when removing non-existent app', () => {
      const removed = appRepo.remove('non-existent.exe');
      expect(removed).toBe(false);
    });
  });

  describe('UsageRepository', () => {
    it('creates today usage with 0s if none exists', () => {
      const app = appRepo.add('chrome.exe', 3600, 14400);
      const usage = usageRepo.getOrCreateTodayUsage(app.id, '2026-10-24');

      expect(usage.appId).toBe(app.id);
      expect(usage.usageDate).toBe('2026-10-24');
      expect(usage.usedSeconds).toBe(0);
      expect(usage.lockedUntilMs).toBeNull();
    });

    it('updates usage seconds and lock timestamp', () => {
      const app = appRepo.add('chrome.exe', 3600, 14400);
      const lockTime = Date.now() + 14400 * 1000;

      usageRepo.updateUsage(app.id, 3600, lockTime, '2026-10-24');

      const usage = usageRepo.getUsage(app.id);
      expect(usage?.usedSeconds).toBe(3600);
      expect(usage?.lockedUntilMs).toBe(lockTime);
    });

    it('automatically resets usage and unlocks when date changes', () => {
      const app = appRepo.add('chrome.exe', 3600, 14400);
      const lockUntil = Date.now() + 14400 * 1000;

      // Day 1: app reached limit and locked
      usageRepo.updateUsage(app.id, 3600, lockUntil, '2026-10-24');

      // Next day: getOrCreateTodayUsage with new date
      const nextDayUsage = usageRepo.getOrCreateTodayUsage(app.id, '2026-10-25');

      expect(nextDayUsage.usageDate).toBe('2026-10-25');
      expect(nextDayUsage.usedSeconds).toBe(0);
      expect(nextDayUsage.lockedUntilMs).toBeNull();
    });
  });
});
