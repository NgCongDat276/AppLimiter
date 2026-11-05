import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseInstance } from 'better-sqlite3';
import { initDatabase } from '../src/database/connection.js';
import { AppRepository } from '../src/database/app.repository.js';
import { UsageRepository } from '../src/database/usage.repository.js';
import { UsageService } from '../src/services/usage.service.js';
import { MonitorService, type MonitorLogger } from '../src/services/monitor.service.js';
import { calculateElapsedUsage } from '../src/core/state-machine.js';
import { MockClock } from '../src/core/clock.js';
import type { AppConfig, AppUsage, ProcessAdapter, ProcessSnapshot } from '../src/core/types.js';

/**
 * Stage 5 — lock & unlock cycles.
 */
describe('state-machine: lock rules', () => {
  const config: AppConfig = {
    id: 1,
    processName: 'notepad.exe',
    limitSeconds: 10,
    lockSeconds: 20,
    enabled: true,
    createdAt: '2026-10-24 10:00:00',
  };
  const t0 = new Date(2026, 9, 24, 12, 0, 0).getTime();
  const usage = (over: Partial<AppUsage> = {}): AppUsage => ({
    appId: 1,
    usageDate: '2026-10-24',
    usedSeconds: 9,
    lockedUntilMs: null,
    updatedAtMs: t0,
    ...over,
  });

  it('locks and requests close when used reaches limit', () => {
    const res = calculateElapsedUsage({
      config,
      currentUsage: usage(),
      isRunning: true,
      lastSampleTimeMs: t0,
      lastWasRunning: true,
      currentNowMs: t0 + 1000,
    });
    expect(res.action).toBe('LOCKED');
    expect(res.newLockedUntilMs).toBe(t0 + 1000 + 20_000);
    expect(res.newUsedSeconds).toBe(10);
    expect(res.shouldCloseProcess).toBe(true);
  });

  it('does not lock below limit', () => {
    const res = calculateElapsedUsage({
      config,
      currentUsage: usage({ usedSeconds: 5 }),
      isRunning: true,
      lastSampleTimeMs: t0,
      lastWasRunning: true,
      currentNowMs: t0 + 1000,
    });
    expect(res.action).toBe('NONE');
    expect(res.newLockedUntilMs).toBeNull();
    expect(res.shouldCloseProcess).toBe(false);
  });

  it('closes app opened while LOCKED and does not add usage (TC-04)', () => {
    const res = calculateElapsedUsage({
      config,
      currentUsage: usage({ usedSeconds: 10, lockedUntilMs: t0 + 15_000 }),
      isRunning: true,
      lastSampleTimeMs: t0,
      lastWasRunning: false,
      currentNowMs: t0 + 1000,
    });
    expect(res.shouldCloseProcess).toBe(true);
    expect(res.elapsedSecondsAdded).toBe(0);
    expect(res.newUsedSeconds).toBe(10);
  });

  it('does not request close when locked app is not running', () => {
    const res = calculateElapsedUsage({
      config,
      currentUsage: usage({ usedSeconds: 10, lockedUntilMs: t0 + 15_000 }),
      isRunning: false,
      lastSampleTimeMs: t0,
      lastWasRunning: false,
      currentNowMs: t0 + 1000,
    });
    expect(res.shouldCloseProcess).toBe(false);
  });

  it('only counts time after locked_until when unlocking mid-interval', () => {
    const res = calculateElapsedUsage({
      config,
      currentUsage: usage({ usedSeconds: 10, lockedUntilMs: t0 + 500 }),
      isRunning: true,
      lastSampleTimeMs: t0,
      lastWasRunning: true,
      currentNowMs: t0 + 1000,
    });
    expect(res.action).toBe('UNLOCKED');
    expect(res.newUsedSeconds).toBeCloseTo(0.5);
  });

  it('locks a non-running app whose usage already exceeds a lowered limit, without close', () => {
    const res = calculateElapsedUsage({
      config,
      currentUsage: usage({ usedSeconds: 30 }),
      isRunning: false,
      lastSampleTimeMs: t0,
      lastWasRunning: false,
      currentNowMs: t0 + 1000,
    });
    expect(res.action).toBe('LOCKED');
    expect(res.shouldCloseProcess).toBe(false);
  });

  it('day change clears a lock that would extend past midnight (TC-06)', () => {
    const lateNight = new Date(2026, 9, 24, 23, 50, 0).getTime();
    const afterMidnight = new Date(2026, 9, 25, 0, 0, 1).getTime();
    const res = calculateElapsedUsage({
      config,
      currentUsage: usage({ usedSeconds: 10, lockedUntilMs: lateNight + 4 * 3600_000 }),
      isRunning: false,
      lastSampleTimeMs: afterMidnight - 1000,
      lastWasRunning: false,
      currentNowMs: afterMidnight,
    });
    expect(res.action).toBe('DAY_RESET');
    expect(res.newLockedUntilMs).toBeNull();
    expect(res.newUsedSeconds).toBe(0);
    expect(res.shouldCloseProcess).toBe(false);
  });
});

describe('MonitorService: lock cycle end-to-end (fake processes)', () => {
  let db: DatabaseInstance;
  let appRepo: AppRepository;
  let usageRepo: UsageRepository;
  let clock: MockClock;
  let usageService: UsageService;
  let running: Set<string>;
  let closeCalls: string[];
  let closeShouldFail: boolean;
  let logs: string[];
  let errors: string[];
  let monitor: MonitorService;

  const logger: MonitorLogger = {
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
  };

  beforeEach(() => {
    db = initDatabase(':memory:');
    appRepo = new AppRepository(db);
    usageRepo = new UsageRepository(db);
    clock = new MockClock(new Date(2026, 9, 24, 10, 0, 0).getTime());
    usageService = new UsageService(usageRepo, clock);
    running = new Set();
    closeCalls = [];
    closeShouldFail = false;
    logs = [];
    errors = [];

    const adapter: ProcessAdapter = {
      getSnapshot: async (): Promise<ProcessSnapshot> => ({
        runningNames: new Set(running),
        pidsByName: new Map([...running].map((n) => [n, [100]])),
        timestampMs: clock.nowMs(),
      }),
      isRunning: async (name) => running.has(name),
      closeProcess: async (name) => {
        closeCalls.push(name);
        if (closeShouldFail) {
          return { success: false, closedCount: 0, error: 'Access is denied.' };
        }
        const was = running.delete(name);
        return { success: true, closedCount: was ? 1 : 0 };
      },
    };

    monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: adapter,
      clock,
      checkpointIntervalMs: 5000,
      logger,
    });
  });

  afterEach(() => {
    if (db && db.open) db.close();
  });

  const tickFor = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }
  };

  it('--limit 10s --lock 20s: locks, closes, re-closes, unlocks with fresh counter (TC-02/04/05)', async () => {
    const app = appRepo.add('notepad.exe', 10, 20);

    // Use 4s, close, then reopen 6s => 10s total => LOCKED
    running.add('notepad.exe');
    await monitor.tick(); // baseline
    await tickFor(4);
    running.delete('notepad.exe');
    await tickFor(3);
    running.add('notepad.exe');
    await tickFor(6);

    expect(closeCalls).toEqual(['notepad.exe']);
    expect(running.has('notepad.exe')).toBe(false);
    expect(logs.some((l) => l.includes('LOCKED notepad.exe'))).toBe(true);

    // Lock persisted to DB immediately (no waiting for checkpoint)
    const dbUsage = usageRepo.getUsage(app.id)!;
    expect(dbUsage.lockedUntilMs).toBe(clock.nowMs() + 20_000);

    // Reopen during lock => closed again on next tick, no usage added
    running.add('notepad.exe');
    await tickFor(1);
    expect(closeCalls.length).toBe(2);
    expect(running.has('notepad.exe')).toBe(false);
    expect(usageService.getStatusInfo(app, false).status).toBe('LOCKED');

    // Wait for lock to expire (20s total since lock)
    await tickFor(19);
    const info = usageService.getStatusInfo(app, false);
    expect(info.status).toBe('AVAILABLE');
    expect(info.usage?.usedSeconds).toBe(0);
    expect(logs.some((l) => l.includes('UNLOCKED notepad.exe'))).toBe(true);

    // Can be used again in the same day
    running.add('notepad.exe');
    await tickFor(3);
    expect(usageService.getOrCreateSession(app).usage.usedSeconds).toBe(3);
    expect(closeCalls.length).toBe(2);
  });

  it('locks multiple times in the same day', async () => {
    appRepo.add('notepad.exe', 5, 5);
    running.add('notepad.exe');
    await monitor.tick();

    for (let cycle = 0; cycle < 3; cycle++) {
      running.add('notepad.exe');
      await tickFor(5); // reach limit -> lock
      await tickFor(5); // lock expires
    }
    expect(logs.filter((l) => l.includes('LOCKED notepad.exe') && !l.includes('UNLOCKED')).length).toBe(3);
  });

  it('two apps lock/unlock independently (TC-18)', async () => {
    const a = appRepo.add('a.exe', 5, 10);
    const b = appRepo.add('b.exe', 8, 10);
    running.add('a.exe');
    running.add('b.exe');
    await monitor.tick();
    await tickFor(5);

    expect(usageService.getStatusInfo(a, false).status).toBe('LOCKED');
    expect(usageService.getStatusInfo(b, true).status).toBe('RUNNING');
    expect(running.has('b.exe')).toBe(true);

    await tickFor(3);
    expect(usageService.getStatusInfo(b, false).status).toBe('LOCKED');
  });

  it('does not touch apps that are not configured (TC-01)', async () => {
    appRepo.add('notepad.exe', 2, 10);
    running.add('notepad.exe');
    running.add('calc.exe');
    await monitor.tick();
    await tickFor(5);
    expect(closeCalls).not.toContain('calc.exe');
    expect(running.has('calc.exe')).toBe(true);
  });

  it('survives close failures, retries every tick, throttles error logs (TC-20)', async () => {
    appRepo.add('notepad.exe', 2, 60);
    closeShouldFail = true;
    running.add('notepad.exe');
    await monitor.tick();
    await tickFor(10);

    expect(closeCalls.length).toBeGreaterThan(5); // retried each tick
    expect(errors.length).toBe(1); // throttled
    expect(errors[0]).toContain('PROCESS_CLOSE_FAILED');
  });

  it('survives closeProcess throwing (TC-14)', async () => {
    appRepo.add('notepad.exe', 2, 60);
    running.add('notepad.exe');
    (monitor as unknown as { processAdapter: ProcessAdapter }).processAdapter.closeProcess =
      async () => {
        throw new Error('process vanished');
      };
    await monitor.tick();
    await expect(tickFor(4)).resolves.toBeUndefined();
    expect(errors.length).toBe(1);
  });

  it('stops monitoring an app removed while locked (TC-12)', async () => {
    appRepo.add('notepad.exe', 2, 60);
    running.add('notepad.exe');
    await monitor.tick();
    await tickFor(3);
    expect(closeCalls.length).toBe(1);

    appRepo.remove('notepad.exe');
    running.add('notepad.exe');
    await tickFor(3);
    monitor.stop(); // flush must not hit FK violation

    expect(closeCalls.length).toBe(1);
    expect(running.has('notepad.exe')).toBe(true);
  });
});
