import { describe, it, expect } from 'vitest';
import {
  getLocalDate,
  startOfLocalDayMs,
  nextLocalMidnightMs,
  splitAcrossMidnight,
  secondsOnDate,
} from '../src/core/date-boundary.js';

describe('date-boundary', () => {
  it('getLocalDate uses local calendar, not UTC', () => {
    // 00:30 local on 25/10 — in UTC+7 this is still 24/10 in UTC
    const ms = new Date(2026, 9, 25, 0, 30, 0).getTime();
    expect(getLocalDate(ms)).toBe('2026-10-25');
  });

  it('startOfLocalDayMs / nextLocalMidnightMs', () => {
    const ms = new Date(2026, 9, 24, 15, 20, 0).getTime();
    expect(startOfLocalDayMs(ms)).toBe(new Date(2026, 9, 24).getTime());
    expect(nextLocalMidnightMs(ms)).toBe(new Date(2026, 9, 25).getTime());
  });

  it('handles month and year rollover', () => {
    expect(getLocalDate(nextLocalMidnightMs(new Date(2026, 9, 31, 12).getTime()))).toBe('2026-11-01');
    expect(getLocalDate(nextLocalMidnightMs(new Date(2026, 11, 31, 23, 59).getTime()))).toBe(
      '2027-01-01'
    );
  });

  it('splitAcrossMidnight splits 23:59:59 -> 00:00:01 into 1s + 1s (TC-16)', () => {
    const start = new Date(2026, 9, 24, 23, 59, 59).getTime();
    const end = new Date(2026, 9, 25, 0, 0, 1).getTime();
    const segs = splitAcrossMidnight(start, end);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ date: '2026-10-24', seconds: 1 });
    expect(segs[1]).toMatchObject({ date: '2026-10-25', seconds: 1 });
    expect(segs[0].endMs).toBe(new Date(2026, 9, 25).getTime());
  });

  it('splitAcrossMidnight keeps a same-day interval whole', () => {
    const start = new Date(2026, 9, 24, 10, 0, 0).getTime();
    const segs = splitAcrossMidnight(start, start + 5000);
    expect(segs).toEqual([{ date: '2026-10-24', startMs: start, endMs: start + 5000, seconds: 5 }]);
  });

  it('splitAcrossMidnight spans multiple days', () => {
    const start = new Date(2026, 9, 24, 23, 0, 0).getTime();
    const end = new Date(2026, 9, 26, 1, 0, 0).getTime();
    const segs = splitAcrossMidnight(start, end);
    expect(segs.map((s) => s.date)).toEqual(['2026-10-24', '2026-10-25', '2026-10-26']);
    expect(segs[0].seconds).toBe(3600);
    expect(segs[2].seconds).toBe(3600);
  });

  it('returns [] for empty or negative intervals (clock moved back, TC-19)', () => {
    const t = new Date(2026, 9, 24, 10).getTime();
    expect(splitAcrossMidnight(t, t)).toEqual([]);
    expect(splitAcrossMidnight(t, t - 1000)).toEqual([]);
  });

  it('secondsOnDate only counts the requested day', () => {
    const start = new Date(2026, 9, 24, 23, 59, 58).getTime();
    const end = new Date(2026, 9, 25, 0, 0, 2).getTime();
    expect(secondsOnDate(start, end, '2026-10-24')).toBe(2);
    expect(secondsOnDate(start, end, '2026-10-25')).toBe(2);
  });
});
