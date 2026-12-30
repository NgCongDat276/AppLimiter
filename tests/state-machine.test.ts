import { describe, it, expect } from 'vitest';
import {
  resolveAppStatus,
  calculateElapsedUsage,
  DEFAULT_MAX_GAP_MS,
} from '../src/core/state-machine.js';
import type { AppConfig, AppUsage } from '../src/core/types.js';

describe('state-machine', () => {
  const sampleConfig: AppConfig = {
    id: 1,
    processName: 'chrome.exe',
    limitSeconds: 3600, // 1h
    lockSeconds: 14400, // 4h
    enabled: true,
    createdAt: '2026-10-24 10:00:00',
  };

  const sampleUsage: AppUsage = {
    appId: 1,
    usageDate: '2026-10-24',
    usedSeconds: 1800, // 30m used
    lockedUntilMs: null,
    updatedAtMs: new Date(2026, 9, 24, 10, 30, 0).getTime(),
  };

  describe('resolveAppStatus', () => {
    const baseNow = new Date(2026, 9, 24, 10, 30, 0).getTime();

    it('returns AVAILABLE when not running and not locked', () => {
      const status = resolveAppStatus(sampleConfig, sampleUsage, false, baseNow, '2026-10-24');
      expect(status.status).toBe('AVAILABLE');
      expect(status.remainingUsageSeconds).toBe(1800);
      expect(status.remainingLockSeconds).toBe(0);
    });

    it('returns RUNNING when running and not locked', () => {
      const status = resolveAppStatus(sampleConfig, sampleUsage, true, baseNow, '2026-10-24');
      expect(status.status).toBe('RUNNING');
      expect(status.remainingUsageSeconds).toBe(1800);
      expect(status.remainingLockSeconds).toBe(0);
    });

    it('returns LOCKED when lockedUntilMs is in the future', () => {
      const lockedUsage: AppUsage = {
        ...sampleUsage,
        lockedUntilMs: baseNow + 7200 * 1000, // locked for 2 more hours
      };
      const status = resolveAppStatus(sampleConfig, lockedUsage, false, baseNow, '2026-10-24');
      expect(status.status).toBe('LOCKED');
      expect(status.remainingLockSeconds).toBe(7200);
      expect(status.remainingUsageSeconds).toBe(0);
    });

    it('resets usage if date is from previous day', () => {
      const oldUsage: AppUsage = {
        ...sampleUsage,
        usageDate: '2026-10-23',
        usedSeconds: 3500,
        lockedUntilMs: baseNow + 3600 * 1000,
      };
      // Today is 2026-10-24
      const status = resolveAppStatus(sampleConfig, oldUsage, false, baseNow, '2026-10-24');
      expect(status.status).toBe('AVAILABLE');
      expect(status.remainingUsageSeconds).toBe(3600); // fresh limit
      expect(status.remainingLockSeconds).toBe(0);
    });

    it('returns AVAILABLE with fresh limit when lock has expired on same day', () => {
      const expiredUsage: AppUsage = {
        ...sampleUsage,
        usedSeconds: 3600,
        lockedUntilMs: baseNow - 5000, // expired 5 seconds ago
      };
      const status = resolveAppStatus(sampleConfig, expiredUsage, false, baseNow, '2026-10-24');
      expect(status.status).toBe('AVAILABLE');
      expect(status.remainingUsageSeconds).toBe(3600); // fresh limit for new cycle
      expect(status.remainingLockSeconds).toBe(0);
      expect(status.usage.usedSeconds).toBe(0);
      expect(status.usage.lockedUntilMs).toBeNull();
    });
  });

  describe('calculateElapsedUsage', () => {
    const t0 = new Date(2026, 9, 24, 12, 0, 0).getTime();

    it('does not add elapsed on the very first sample (baseline setup)', () => {
      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: sampleUsage,
        isRunning: true,
        lastSampleTimeMs: null, // first observation
        lastWasRunning: false,
        currentNowMs: t0,
      });

      expect(res.elapsedSecondsAdded).toBe(0);
      expect(res.newUsedSeconds).toBe(sampleUsage.usedSeconds);
      expect(res.wasGapIgnored).toBe(false);
    });

    it('adds elapsed time when app is running within maxGapMs', () => {
      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: sampleUsage,
        isRunning: true,
        lastSampleTimeMs: t0,
        lastWasRunning: false,
        currentNowMs: t0 + 1000,
      });

      expect(res.elapsedSecondsAdded).toBe(1);
      expect(res.newUsedSeconds).toBe(sampleUsage.usedSeconds + 1);
    });

    it('does not add elapsed when app is not currently running', () => {
      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: sampleUsage,
        isRunning: false,
        lastSampleTimeMs: t0,
        lastWasRunning: true,
        currentNowMs: t0 + 1000,
      });

      expect(res.elapsedSecondsAdded).toBe(0);
      expect(res.newUsedSeconds).toBe(sampleUsage.usedSeconds);
    });

    it('adds elapsed time when app was running and is still running', () => {
      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: sampleUsage,
        isRunning: true,
        lastSampleTimeMs: t0,
        lastWasRunning: true,
        currentNowMs: t0 + 1000, // 1 second elapsed
      });

      expect(res.elapsedSecondsAdded).toBe(1);
      expect(res.newUsedSeconds).toBe(sampleUsage.usedSeconds + 1);
    });

    it('ignores sleep/suspension gaps greater than maxGapMs', () => {
      // 1 hour gap (e.g. laptop put to sleep)
      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: sampleUsage,
        isRunning: true,
        lastSampleTimeMs: t0,
        lastWasRunning: true,
        currentNowMs: t0 + 3600 * 1000, // 1 hour later
        maxGapMs: DEFAULT_MAX_GAP_MS, // 3000ms
      });

      expect(res.wasGapIgnored).toBe(true);
      expect(res.elapsedSecondsAdded).toBe(0);
      expect(res.newUsedSeconds).toBe(sampleUsage.usedSeconds);
    });

    it('handles midnight transition and resets usedSeconds and lock', () => {
      // 2026-10-24 23:59:59
      const tPreMidnight = new Date(2026, 9, 24, 23, 59, 59).getTime();
      // 2026-10-25 00:00:01
      const tPostMidnight = new Date(2026, 9, 25, 0, 0, 1).getTime();

      const lockedUsage: AppUsage = {
        ...sampleUsage,
        usageDate: '2026-10-24',
        usedSeconds: 3600,
        lockedUntilMs: tPostMidnight + 7200 * 1000,
      };

      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: lockedUsage,
        isRunning: true,
        lastSampleTimeMs: tPreMidnight,
        lastWasRunning: true,
        currentNowMs: tPostMidnight,
      });

      expect(res.isDateChanged).toBe(true);
      expect(res.action).toBe('DAY_RESET');
      expect(res.newUsageDate).toBe('2026-10-25');
      expect(res.newLockedUntilMs).toBeNull(); // unlocked!
      // Only 1 second post midnight counted
      expect(res.newUsedSeconds).toBe(1);
    });

    it('does not accumulate usage while LOCKED', () => {
      const lockedUsage: AppUsage = {
        ...sampleUsage,
        lockedUntilMs: t0 + 10000, // locked for 10s more
      };

      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: lockedUsage,
        isRunning: true,
        lastSampleTimeMs: t0,
        lastWasRunning: true,
        currentNowMs: t0 + 1000,
      });

      expect(res.elapsedSecondsAdded).toBe(0);
      expect(res.newUsedSeconds).toBe(lockedUsage.usedSeconds);
    });

    it('unlocks and resets usedSeconds when lock expires and app is not running', () => {
      const lockedUsage: AppUsage = {
        ...sampleUsage,
        lockedUntilMs: t0, // lock expires at t0
      };

      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: lockedUsage,
        isRunning: false,
        lastSampleTimeMs: t0,
        lastWasRunning: false,
        currentNowMs: t0 + 1000,
      });

      expect(res.action).toBe('UNLOCKED');
      expect(res.newLockedUntilMs).toBeNull();
      expect(res.newUsedSeconds).toBe(0); // new cycle starts at 0
    });

    it('unlocks and begins counting new cycle when lock expires and app is running', () => {
      const lockedUsage: AppUsage = {
        ...sampleUsage,
        lockedUntilMs: t0, // lock expires at t0
      };

      const res = calculateElapsedUsage({
        config: sampleConfig,
        currentUsage: lockedUsage,
        isRunning: true,
        lastSampleTimeMs: t0,
        lastWasRunning: false,
        currentNowMs: t0 + 1000,
      });

      expect(res.action).toBe('UNLOCKED');
      expect(res.newLockedUntilMs).toBeNull();
      // Started new cycle from 0, added 1s of new runtime
      expect(res.newUsedSeconds).toBe(1);
    });
  });
});
