import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseInstance } from 'better-sqlite3';
import { initDatabase } from '../src/database/connection.js';
import { AppRepository } from '../src/database/app.repository.js';
import { UsageRepository } from '../src/database/usage.repository.js';
import { UsageService } from '../src/services/usage.service.js';
import { MockClock } from '../src/core/clock.js';
import type { AppConfig } from '../src/core/types.js';

describe('UsageService', () => {
  let db: DatabaseInstance;
  let appRepo: AppRepository;
  let usageRepo: UsageRepository;
  let clock: MockClock;
  let usageService: UsageService;
  let testApp: AppConfig;

  const initialMs = new Date(2026, 9, 24, 10, 0, 0).getTime();

  beforeEach(() => {
    db = initDatabase(':memory:');
    appRepo = new AppRepository(db);
    usageRepo = new UsageRepository(db);
    clock = new MockClock(initialMs);
    usageService = new UsageService(usageRepo, clock);

    // Limit 1h (3600s), lock 4h (14400s)
    testApp = appRepo.add('chrome.exe', 3600, 14400);
  });

  afterEach(() => {
    if (db && db.open) {
      db.close();
    }
  });

  it('stage 4 core criteria: accumulates usage correctly (20s + 40s = 60s)', () => {
    const runningSet = new Set(['chrome.exe']);
    const stoppedSet = new Set<string>();

    // 1. Initial tick (t=0): establishes baseline, adds 0s
    usageService.recordTick([testApp], runningSet, clock.nowMs());
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(0);

    // 2. Runs for 20 seconds (1 tick per second)
    for (let i = 0; i < 20; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], runningSet, clock.nowMs());
    }
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(20);

    // 3. App closes and stays closed for 15 seconds
    for (let i = 0; i < 15; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], stoppedSet, clock.nowMs());
    }
    // Counter pauses when app is closed!
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(20);

    // 4. App reopens and runs for another 40 seconds
    for (let i = 0; i < 40; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], runningSet, clock.nowMs());
    }

    // Total usage = 20s + 40s = 60s!
    const session = usageService.getOrCreateSession(testApp);
    expect(session.usage.usedSeconds).toBe(60);
  });

  it('does not multiply time for multiple processes of the same app', () => {
    // Process service identifies chrome.exe whether it has 1 PID or 10 PIDs.
    // The running set has 'chrome.exe'
    const runningSet = new Set(['chrome.exe']);

    usageService.recordTick([testApp], runningSet, clock.nowMs());

    // Run for 10 seconds
    for (let i = 0; i < 10; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], runningSet, clock.nowMs());
    }

    // Time added should be exactly 10s, not multiplied
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(10);
  });

  it('ignores sleep/suspension gaps greater than maxGapMs', () => {
    const runningSet = new Set(['chrome.exe']);

    // Baseline tick
    usageService.recordTick([testApp], runningSet, clock.nowMs());

    // Advance 5 seconds normally (5 ticks)
    for (let i = 0; i < 5; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], runningSet, clock.nowMs());
    }
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(5);

    // Computer goes to sleep for 2 hours (7200 seconds)
    clock.advanceSeconds(7200);

    // First tick after resume: gap is detected and ignored!
    const res = usageService.recordTick([testApp], runningSet, clock.nowMs());
    expect(res.get(testApp.id)?.wasGapIgnored).toBe(true);
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(5);

    // Subsequent normal tick adds 1s
    clock.advanceSeconds(1);
    usageService.recordTick([testApp], runningSet, clock.nowMs());
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(6);
  });

  it('persists dirty usage to SQLite via checkpoint', () => {
    const runningSet = new Set(['chrome.exe']);

    usageService.recordTick([testApp], runningSet, clock.nowMs());
    for (let i = 0; i < 15; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], runningSet, clock.nowMs());
    }

    expect(usageService.hasPendingChanges()).toBe(true);

    // Checkpoint to DB
    const saved = usageService.checkpoint();
    expect(saved).toBe(1);
    expect(usageService.hasPendingChanges()).toBe(false);

    // Read directly from DB
    const dbUsage = usageRepo.getUsage(testApp.id);
    expect(dbUsage?.usedSeconds).toBe(15);
  });

  it('resumes previous usage when monitor restarts', () => {
    // 1. First monitor run: accumulates 45 seconds and saves to DB
    const runningSet = new Set(['chrome.exe']);
    usageService.recordTick([testApp], runningSet, clock.nowMs());
    for (let i = 0; i < 45; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], runningSet, clock.nowMs());
    }
    usageService.checkpoint();

    // 2. Monitor stops for 10 minutes
    clock.advanceSeconds(600);

    // 3. Monitor restarts: create a new UsageService instance
    const newUsageService = new UsageService(usageRepo, clock);
    expect(newUsageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(45);

    // 4. Resume tracking: first tick establishes baseline, no gap added
    newUsageService.recordTick([testApp], runningSet, clock.nowMs());
    expect(newUsageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(45);

    // 5. App runs for another 15 seconds
    for (let i = 0; i < 15; i++) {
      clock.advanceSeconds(1);
      newUsageService.recordTick([testApp], runningSet, clock.nowMs());
    }

    // Total = 45s + 15s = 60s
    expect(newUsageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(60);
  });

  it('resets usage at midnight boundary', () => {
    // Clock at 23:59:58 on 2026-10-24
    const preMidnight = new Date(2026, 9, 24, 23, 59, 58).getTime();
    clock.setTime(preMidnight);

    const runningSet = new Set(['chrome.exe']);
    usageService.recordTick([testApp], runningSet, clock.nowMs());

    // Advance 1s to 23:59:59
    clock.advanceSeconds(1);
    usageService.recordTick([testApp], runningSet, clock.nowMs());
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(1);

    // Advance 2s to 00:00:01 on 2026-10-25
    clock.advanceSeconds(2);
    const results = usageService.recordTick([testApp], runningSet, clock.nowMs());

    const appResult = results.get(testApp.id);
    expect(appResult?.isDateChanged).toBe(true);
    expect(appResult?.action).toBe('DAY_RESET');
    expect(usageService.getOrCreateSession(testApp).usage.usageDate).toBe('2026-10-25');
    // Only 1 second counted in the new day
    expect(usageService.getOrCreateSession(testApp).usage.usedSeconds).toBe(1);
  });

  it('provides accurate status information', () => {
    const runningSet = new Set(['chrome.exe']);

    // Before running: AVAILABLE
    const initialStatus = usageService.getStatusInfo(testApp, false);
    expect(initialStatus.status).toBe('AVAILABLE');
    expect(initialStatus.remainingUsageSeconds).toBe(3600);

    // Running: RUNNING
    usageService.recordTick([testApp], runningSet, clock.nowMs());
    for (let i = 0; i < 600; i++) {
      clock.advanceSeconds(1);
      usageService.recordTick([testApp], runningSet, clock.nowMs());
    }

    const runningStatus = usageService.getStatusInfo(testApp, true);
    expect(runningStatus.status).toBe('RUNNING');
    expect(runningStatus.remainingUsageSeconds).toBe(3000); // 3600 - 600
  });
});
