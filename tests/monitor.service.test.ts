import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Database as DatabaseInstance } from 'better-sqlite3';
import { initDatabase } from '../src/database/connection.js';
import { AppRepository } from '../src/database/app.repository.js';
import { UsageRepository } from '../src/database/usage.repository.js';
import { UsageService } from '../src/services/usage.service.js';
import { MonitorService } from '../src/services/monitor.service.js';
import { MockClock } from '../src/core/clock.js';
import type { ProcessAdapter, ProcessSnapshot } from '../src/core/types.js';

describe('MonitorService', () => {
  let db: DatabaseInstance;
  let appRepo: AppRepository;
  let usageRepo: UsageRepository;
  let clock: MockClock;
  let usageService: UsageService;

  beforeEach(() => {
    db = initDatabase(':memory:');
    appRepo = new AppRepository(db);
    usageRepo = new UsageRepository(db);
    clock = new MockClock(new Date(2026, 9, 24, 10, 0, 0).getTime());
    usageService = new UsageService(usageRepo, clock);

    appRepo.add('chrome.exe', 3600, 14400);
    appRepo.add('discord.exe', 7200, 10800);
  });

  afterEach(() => {
    if (db && db.open) {
      db.close();
    }
  });

  it('calls getSnapshot only once per tick for all apps', async () => {
    let snapshotCalls = 0;
    const mockProcessAdapter: ProcessAdapter = {
      getSnapshot: async (): Promise<ProcessSnapshot> => {
        snapshotCalls++;
        return {
          runningNames: new Set(['chrome.exe']),
          pidsByName: new Map([['chrome.exe', [1234, 5678]]]),
          timestampMs: clock.nowMs(),
        };
      },
      isRunning: async () => true,
      closeProcess: async () => ({ success: true, closedCount: 0 }),
    };

    const monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: mockProcessAdapter,
      clock,
      pollingIntervalMs: 1000,
      checkpointIntervalMs: 5000,
    });

    // 1 tick with 2 apps configured
    await monitor.tick();

    // Snapshot should only be called ONCE
    expect(snapshotCalls).toBe(1);
  });

  it('checkpoints dirty usage to DB when checkpoint interval is reached', async () => {
    const mockProcessAdapter: ProcessAdapter = {
      getSnapshot: async (): Promise<ProcessSnapshot> => ({
        runningNames: new Set(['chrome.exe']),
        pidsByName: new Map([['chrome.exe', [101]]]),
        timestampMs: clock.nowMs(),
      }),
      isRunning: async () => true,
      closeProcess: async () => ({ success: true, closedCount: 0 }),
    };

    const monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: mockProcessAdapter,
      clock,
      pollingIntervalMs: 1000,
      checkpointIntervalMs: 3000, // checkpoint every 3s
    });

    // Tick 1 (t=0)
    await monitor.tick();
    const chrome = appRepo.findByProcessName('chrome.exe')!;

    // Tick 2 (t=1s)
    clock.advanceSeconds(1);
    await monitor.tick();
    // DB not yet checkpointed (interval is 3s)
    expect(usageRepo.getUsage(chrome.id)?.usedSeconds ?? 0).toBe(0);

    // Tick 3 (t=3s)
    clock.advanceSeconds(2);
    await monitor.tick();

    // Checkpointed!
    const dbUsage = usageRepo.getUsage(chrome.id);
    expect(dbUsage?.usedSeconds).toBe(3);
  });

  it('stops and flushes pending dirty usage to SQLite', async () => {
    const mockProcessAdapter: ProcessAdapter = {
      getSnapshot: async (): Promise<ProcessSnapshot> => ({
        runningNames: new Set(['chrome.exe']),
        pidsByName: new Map([['chrome.exe', [101]]]),
        timestampMs: clock.nowMs(),
      }),
      isRunning: async () => true,
      closeProcess: async () => ({ success: true, closedCount: 0 }),
    };

    const monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: mockProcessAdapter,
      clock,
      pollingIntervalMs: 100,
      checkpointIntervalMs: 60000, // long interval
    });

    await monitor.tick();
    clock.advanceSeconds(2);
    await monitor.tick();

    const chrome = appRepo.findByProcessName('chrome.exe')!;
    // In-memory has 2s, but DB hasn't been saved because interval is 60s
    expect(usageRepo.getUsage(chrome.id)?.usedSeconds ?? 0).toBe(0);

    // Calling stop() should immediately flush
    monitor.stop();

    expect(usageRepo.getUsage(chrome.id)?.usedSeconds).toBe(2);
  });
});

