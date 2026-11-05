import { describe, it, expect } from 'vitest';
import { SystemClock, MockClock, formatLocalDate } from '../src/core/clock.js';

describe('formatLocalDate', () => {
  it('formats dates as YYYY-MM-DD in local time', () => {
    const d = new Date(2026, 9, 24, 15, 30, 0); // Oct 24, 2026
    expect(formatLocalDate(d)).toBe('2026-10-24');
  });
});

describe('SystemClock', () => {
  it('returns current timestamp and local date format', () => {
    const clock = new SystemClock();
    const now = clock.nowMs();
    expect(now).toBeGreaterThan(0);
    expect(clock.localDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(clock.nowDate()).toBeInstanceOf(Date);
  });
});

describe('MockClock', () => {
  it('allows manual time advancing and setting', () => {
    // 2026-10-24 10:00:00
    const startMs = new Date(2026, 9, 24, 10, 0, 0).getTime();
    const clock = new MockClock(startMs);

    expect(clock.nowMs()).toBe(startMs);
    expect(clock.localDate()).toBe('2026-10-24');

    // Advance by 30 seconds
    clock.advanceSeconds(30);
    expect(clock.nowMs()).toBe(startMs + 30000);

    // Advance by 1500 ms
    clock.advanceMs(1500);
    expect(clock.nowMs()).toBe(startMs + 31500);

    // Cross into next day: advance by 14 hours
    clock.advanceSeconds(14 * 3600);
    expect(clock.localDate()).toBe('2026-10-25');
  });
});

