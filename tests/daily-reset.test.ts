import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseInstance } from 'better-sqlite3';
import { initDatabase } from '../src/database/connection.js';
import { AppRepository } from '../src/database/app.repository.js';
import { UsageRepository } from '../src/database/usage.repository.js';
import { UsageService } from '../src/services/usage.service.js';
import { MonitorService, type MonitorLogger } from '../src/services/monitor.service.js';
import { MockClock } from '../src/core/clock.js';
import type { ProcessAdapter, ProcessSnapshot } from '../src/core/types.js';

/**
 * Stage 6 — daily reset at local 00:00 (plan section 3.3-3.6, TC-06/07/08/16/17).
 */
describe('Daily reset at 00:00', () => {
  let db: DatabaseInstance;
  let appRepo: AppRepository;
  let usageRepo: UsageRepository;
  let clock: MockClock;
  let usageService: UsageService;
  let monitor: MonitorService;
  let running: Set<string>;
  let closeCalls: string[];
  let logs: string[];

  const at = (d: number, h: number, m: number, s: number, ms = 0) =>
    new Date(2026, 9, d, h, m, s, ms).getTime();

  const logger: MonitorLogger = { log: (m) => logs.push(m), error: (m) => logs.push(m) };

  const makeMonitor = (svc: UsageService) => {
    const adapter: ProcessAdapter = {
      getSnapshot: async (): Promise<ProcessSnapshot> => ({
        runningNames: new Set(running),
        pidsByName: new Map([...running].map((n) => [n, [1]])),
        timestampMs: clock.nowMs(),
      }),
      isRunning: async (n) => running.has(n),
      closeProcess: async (n) => {
        closeCalls.push(n);
        return { success: true, closedCount: running.delete(n) ? 1 : 0 };
      },
    };
    return new MonitorService({
      appRepo,
      usageService: svc,
      processAdapter: adapter,
      clock,
      pollingIntervalMs: 60_000,
      logger,
    });
  };

  beforeEach(() => {
    db = initDatabase(':memory:');
    appRepo = new AppRepository(db);
    usageRepo = new UsageRepository(db);
    clock = new MockClock(at(24, 23, 0, 0));
    usageService = new UsageService(usageRepo, clock);
    running = new Set();
    closeCalls = [];
    logs = [];
    monitor = makeMonitor(usageService);
  });

  afterEach(() => {
    monitor.stop();
    if (db.open) db.close();
  });

  const tickEverySecondUntil = async (endMs: number) => {
    while (clock.nowMs() < endMs) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }
  };

  it('fake clock 23:59:58 -> 00:00:02: old-day seconds never leak into the new day', async () => {
    const app = appRepo.add('notepad.exe', 3600, 3600);
    clock.setTime(at(24, 23, 59, 58));
    running.add('notepad.exe');
    await monitor.tick(); // baseline

    clock.advanceSeconds(1); // 23:59:59
    await monitor.tick();
    expect(usageService.getOrCreateSession(app).usage.usedSeconds).toBe(1);

    clock.advanceSeconds(1); // 00:00:00 -> interval entirely on old day
    await monitor.tick();
    let usage = usageService.getOrCreateSession(app).usage;
    expect(usage.usageDate).toBe('2026-10-25');
    expect(usage.usedSeconds).toBe(0);

    await tickEverySecondUntil(at(25, 0, 0, 2));
    usage = usageService.getOrCreateSession(app).usage;
    expect(usage.usedSeconds).toBe(2);

    // Persisted immediately on DAY_RESET; still exactly one row per app
    expect(usageRepo.getUsage(app.id)?.usageDate).toBe('2026-10-25');
    expect(usageRepo.getAllCurrentUsages()).toHaveLength(1);
    expect(logs.some((l) => l.includes('DAY_RESET notepad.exe'))).toBe(true);
  });

  it('tick spanning 23:59:59 -> 00:00:01 counts only the post-midnight second (TC-16)', async () => {
    const app = appRepo.add('notepad.exe', 3600, 3600);
    clock.setTime(at(24, 23, 59, 59));
    running.add('notepad.exe');
    await monitor.tick();
    clock.advanceSeconds(2);
    await monitor.tick();
    expect(usageService.getOrCreateSession(app).usage.usedSeconds).toBe(1);
  });

  it('app used 59m before midnight keeps running after 00:00 and restarts from 0 (TC-07)', async () => {
    const app = appRepo.add('notepad.exe', 3600, 4 * 3600);
    usageRepo.updateUsage(app.id, 59 * 60, null, '2026-10-24', at(24, 23, 59, 0));

    clock.setTime(at(24, 23, 59, 50));
    running.add('notepad.exe');
    await monitor.tick();
    await tickEverySecondUntil(at(25, 0, 0, 30));

    const usage = usageService.getOrCreateSession(app).usage;
    expect(usage.usageDate).toBe('2026-10-25');
    expect(usage.usedSeconds).toBe(30);
    expect(usage.lockedUntilMs).toBeNull();
    expect(closeCalls).toEqual([]); // not closed just because of the reset
    expect(running.has('notepad.exe')).toBe(true);
  });

  it('lock from 23:50 to 03:50 is cleared at 00:00 (TC-06)', async () => {
    const app = appRepo.add('notepad.exe', 60, 4 * 3600);
    usageRepo.updateUsage(app.id, 60, at(25, 3, 50, 0), '2026-10-24', at(24, 23, 50, 0));

    clock.setTime(at(24, 23, 59, 58));
    await monitor.tick();
    expect(usageService.getStatusInfo(app, false).status).toBe('LOCKED');

    // Opening it before midnight -> closed
    running.add('notepad.exe');
    clock.advanceSeconds(1);
    await monitor.tick();
    expect(closeCalls).toHaveLength(1);

    // After midnight: available again, may be opened
    await tickEverySecondUntil(at(25, 0, 0, 1));
    running.add('notepad.exe');
    await tickEverySecondUntil(at(25, 0, 0, 5));
    expect(closeCalls).toHaveLength(1);
    const info = usageService.getStatusInfo(app, true);
    expect(info.status).toBe('RUNNING');
    expect(usageRepo.getUsage(app.id)?.lockedUntilMs).toBeNull();
  });

  it('limit reached right at midnight does not carry the old-day lock over (TC-17)', async () => {
    const app = appRepo.add('notepad.exe', 60, 3600);
    usageRepo.updateUsage(app.id, 59.5, null, '2026-10-24', at(24, 23, 59, 59));

    clock.setTime(at(24, 23, 59, 59, 500));
    running.add('notepad.exe');
    await monitor.tick(); // baseline
    clock.setTime(at(25, 0, 0, 0, 500)); // 1s tick crossing midnight; old day would hit 60s
    await monitor.tick();

    const usage = usageService.getOrCreateSession(app).usage;
    expect(usage.usageDate).toBe('2026-10-25');
    expect(usage.lockedUntilMs).toBeNull();
    expect(usage.usedSeconds).toBeCloseTo(0.5);
    expect(closeCalls).toEqual([]);
  });

  it('lock that started at 23:59:59 is released at 00:00 (TC-17 variant)', async () => {
    const app = appRepo.add('notepad.exe', 10, 3600);
    clock.setTime(at(24, 23, 59, 49));
    running.add('notepad.exe');
    await monitor.tick();
    await tickEverySecondUntil(at(24, 23, 59, 59));
    expect(usageService.getStatusInfo(app, false).status).toBe('LOCKED');

    await tickEverySecondUntil(at(25, 0, 0, 1));
    expect(usageService.getStatusInfo(app, false).status).toBe('AVAILABLE');
  });

  it('monitor off at 23:00 day 22, restarted 08:00 day 23: usage=0, unlocked, apps kept (TC-08)', async () => {
    const chrome = appRepo.add('chrome.exe', 3600, 4 * 3600);
    const discord = appRepo.add('discord.exe', 7200, 3 * 3600);
    usageRepo.updateUsage(chrome.id, 3600, at(23, 2, 0, 0), '2026-10-22', at(22, 23, 0, 0));
    usageRepo.updateUsage(discord.id, 1200, null, '2026-10-22', at(22, 23, 0, 0));

    // Next morning: fresh process, fresh services
    clock.setTime(at(23, 8, 0, 0));
    const freshService = new UsageService(usageRepo, clock);
    monitor = makeMonitor(freshService);
    monitor.start();
    await new Promise((r) => setTimeout(r, 20));
    monitor.stop();

    for (const app of [chrome, discord]) {
      const u = usageRepo.getUsage(app.id)!;
      expect(u.usageDate).toBe('2026-10-23');
      expect(u.usedSeconds).toBe(0);
      expect(u.lockedUntilMs).toBeNull();
    }
    expect(appRepo.list().map((a) => a.processName)).toEqual(['chrome.exe', 'discord.exe']);
    expect(usageRepo.getAllCurrentUsages()).toHaveLength(2);
    expect(logs.some((l) => l.includes('DAY_RESET 2 app(s)'))).toBe(true);
  });

  it('restart within the same day keeps usage and lock (TC-09 / FR-11)', () => {
    const app = appRepo.add('notepad.exe', 3600, 3600);
    const lockedUntil = at(24, 23, 30, 0);
    usageRepo.updateUsage(app.id, 3600, lockedUntil, '2026-10-24', at(24, 22, 30, 0));

    const res = usageService.resetStaleUsage(at(24, 23, 0, 0));
    expect(res.reset).toBe(0);
    const u = usageRepo.getUsage(app.id)!;
    expect(u.usedSeconds).toBe(3600);
    expect(u.lockedUntilMs).toBe(lockedUntil);
  });

  it('resetStaleUsage removes orphan usage rows', () => {
    const app = appRepo.add('notepad.exe', 3600, 3600);
    usageRepo.updateUsage(app.id, 10, null, '2026-10-24', at(24, 10, 0, 0));
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM apps WHERE id = ?').run(app.id);
    db.pragma('foreign_keys = ON');

    const res = usageRepo.resetStaleUsage('2026-10-24', at(24, 11, 0, 0));
    expect(res.deleted).toBe(1);
    expect(usageRepo.getAllCurrentUsages()).toHaveLength(0);
  });

  it('sleep across midnight does not count the sleep as usage on the new day', async () => {
    const app = appRepo.add('notepad.exe', 3600, 3600);
    clock.setTime(at(24, 23, 0, 0));
    running.add('notepad.exe');
    await monitor.tick();
    clock.setTime(at(25, 7, 0, 0)); // laptop slept 8h
    await monitor.tick();
    const usage = usageService.getOrCreateSession(app).usage;
    expect(usage.usageDate).toBe('2026-10-25');
    expect(usage.usedSeconds).toBe(0);
  });
});
