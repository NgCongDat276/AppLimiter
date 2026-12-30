import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseInstance } from 'better-sqlite3';
import { initDatabase } from '../src/database/connection.js';
import { AppRepository } from '../src/database/app.repository.js';
import { UsageRepository } from '../src/database/usage.repository.js';
import { UsageService } from '../src/services/usage.service.js';
import { MonitorService } from '../src/services/monitor.service.js';
import {
  NotificationService,
  buildWindowsToastScript,
  escapeXml,
  escapePowerShellSingleQuoted,
} from '../src/services/notification.service.js';
import { MockClock } from '../src/core/clock.js';
import type { NotificationAdapter, ProcessAdapter, ProcessSnapshot } from '../src/core/types.js';

describe('NotificationService', () => {
  it('escapes XML and PowerShell single quotes safely', () => {
    expect(escapeXml(`<app & "test" 'ok'>`)).toBe('&lt;app &amp; &quot;test&quot; &apos;ok&apos;&gt;');
    expect(escapePowerShellSingleQuoted("it's ok")).toBe("it''s ok");

    const script = buildWindowsToastScript("App's <Title>", 'Remaining & 5m');
    expect(script).toContain('ToastNotificationManager');
    expect(script).toContain('&lt;Title&gt;');
    expect(script).toContain('Remaining &amp; 5m');
    expect(script).toContain("App&apos;s");
  });

  it('invokes sendFn when enabled and skips when disabled', async () => {
    const sent: Array<{ title: string; message: string }> = [];
    const service = new NotificationService({
      sendFn: async (title, message) => {
        sent.push({ title, message });
      },
      enabled: true,
    });

    await service.notify('Title 1', 'Body 1');
    expect(sent).toEqual([{ title: 'Title 1', message: 'Body 1' }]);

    const disabledService = new NotificationService({
      sendFn: async (title, message) => {
        sent.push({ title, message });
      },
      enabled: false,
    });

    await disabledService.notify('Title 2', 'Body 2');
    expect(sent).toHaveLength(1);
  });
});

describe('MonitorService warning & lock notifications', () => {
  let db: DatabaseInstance;
  let appRepo: AppRepository;
  let usageRepo: UsageRepository;
  let clock: MockClock;
  let usageService: UsageService;
  let runningApps: Set<string>;
  let notifications: Array<{ title: string; message: string }>;
  let mockProcessAdapter: ProcessAdapter;
  let mockNotificationAdapter: NotificationAdapter;

  beforeEach(() => {
    db = initDatabase(':memory:');
    appRepo = new AppRepository(db);
    usageRepo = new UsageRepository(db);
    clock = new MockClock(new Date(2026, 9, 24, 10, 0, 0).getTime());
    usageService = new UsageService(usageRepo, clock);
    runningApps = new Set(['chrome.exe']);
    notifications = [];

    mockProcessAdapter = {
      getSnapshot: async (): Promise<ProcessSnapshot> => ({
        runningNames: new Set(runningApps),
        pidsByName: new Map(Array.from(runningApps).map((n, i) => [n, [1000 + i]])),
        timestampMs: clock.nowMs(),
      }),
      isRunning: async (name) => runningApps.has(name),
      closeProcess: async (name) => {
        runningApps.delete(name);
        return { success: true, closedCount: 1, gracefulClosedCount: 1, forcedClosedCount: 0 };
      },
    };

    mockNotificationAdapter = {
      notify: async (title, message) => {
        notifications.push({ title, message });
      },
    };
  });

  afterEach(() => {
    if (db && db.open) {
      db.close();
    }
  });

  it('sends 5m and 1m warning notifications once each, then a LOCKED notification', async () => {
    // Limit 10m (600s), lock 30m (1800s)
    appRepo.add('chrome.exe', 600, 1800);

    const monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: mockProcessAdapter,
      notificationAdapter: mockNotificationAdapter,
      clock,
      logger: { log: () => {}, error: () => {} },
    });

    // Baseline tick (t=0s, remaining=600s)
    await monitor.tick();
    expect(notifications).toHaveLength(0);

    // Advance 299s (remaining = 301s > 300s) -> no warning yet
    for (let i = 0; i < 299; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }
    expect(notifications).toHaveLength(0);

    // Advance 1s (used = 300s, remaining = 300s = 5m) -> 5m warning fires once
    clock.advanceSeconds(1);
    await monitor.tick();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].title).toContain('chrome.exe');
    expect(notifications[0].message).toContain('5m');

    // Advance 239s (used = 539s, remaining = 61s) -> no duplicate 5m warning
    for (let i = 0; i < 239; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }
    expect(notifications).toHaveLength(1);

    // Advance 1s (used = 540s, remaining = 60s = 1m) -> 1m warning fires once
    clock.advanceSeconds(1);
    await monitor.tick();
    expect(notifications).toHaveLength(2);
    expect(notifications[1].message).toContain('1m');

    // Advance 59s (used = 599s, remaining = 1s) -> no duplicate 1m warning
    for (let i = 0; i < 59; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }
    expect(notifications).toHaveLength(2);

    // Advance 1s (used = 600s) -> LOCKED notification fires
    clock.advanceSeconds(1);
    await monitor.tick();
    expect(notifications).toHaveLength(3);
    expect(notifications[2].title).toContain('đã hết giờ');
    expect(notifications[2].message).toContain('30m');
  });

  it('skips warning thresholds greater than or equal to the app limit', async () => {
    // Limit 2m (120s): 5m (300s) should be skipped, only 1m (60s) should fire
    appRepo.add('chrome.exe', 120, 600);

    const monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: mockProcessAdapter,
      notificationAdapter: mockNotificationAdapter,
      clock,
      logger: { log: () => {}, error: () => {} },
    });

    await monitor.tick();
    for (let i = 0; i < 60; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }

    expect(notifications).toHaveLength(1);
    expect(notifications[0].message).toContain('1m');
  });

  it('resets warning tracking after lock expires so the next cycle gets fresh warnings', async () => {
    // Limit 2m (120s), lock 1m (60s)
    appRepo.add('chrome.exe', 120, 60);

    const monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: mockProcessAdapter,
      notificationAdapter: mockNotificationAdapter,
      clock,
      logger: { log: () => {}, error: () => {} },
    });

    // Cycle 1: run 120s -> 1m warning + LOCKED
    await monitor.tick();
    for (let i = 0; i < 120; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }
    expect(notifications).toHaveLength(2);

    // Wait 61s for lock to expire and reopen app
    clock.advanceSeconds(61);
    runningApps.add('chrome.exe');
    await monitor.tick(); // UNLOCKED

    // Cycle 2: run 60s -> 1m warning fires again!
    for (let i = 0; i < 60; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }
    expect(notifications).toHaveLength(3);
    expect(notifications[2].message).toContain('1m');
  });

  it('does not crash monitor tick when notification delivery fails', async () => {
    appRepo.add('chrome.exe', 120, 600);
    const errors: string[] = [];

    const failingNotifier: NotificationAdapter = {
      notify: async () => {
        throw new Error('Toast subsystem unavailable');
      },
    };

    const monitor = new MonitorService({
      appRepo,
      usageService,
      processAdapter: mockProcessAdapter,
      notificationAdapter: failingNotifier,
      clock,
      logger: { log: () => {}, error: (msg) => errors.push(msg) },
    });

    await monitor.tick();
    for (let i = 0; i < 60; i++) {
      clock.advanceSeconds(1);
      await monitor.tick();
    }

    expect(errors.some((e) => e.includes('NOTIFICATION_FAILED'))).toBe(true);
  });
});
