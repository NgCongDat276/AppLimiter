import type { Clock } from './types.js';

/**
 * Format a Date object into 'YYYY-MM-DD' according to machine local time.
 */
export function formatLocalDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * SystemClock implementation backed by real system Date and wall-clock time.
 */
export class SystemClock implements Clock {
  public nowMs(): number {
    return Date.now();
  }

  public nowDate(): Date {
    return new Date();
  }

  public localDate(ms?: number): string {
    const d = ms !== undefined ? new Date(ms) : new Date();
    return formatLocalDate(d);
  }
}

/**
 * MockClock for deterministic unit testing.
 * Allows manually stepping time forward or jumping across dates.
 */
export class MockClock implements Clock {
  private currentMs: number;

  constructor(initialMs?: number) {
    this.currentMs = initialMs ?? Date.now();
  }

  public nowMs(): number {
    return this.currentMs;
  }

  public nowDate(): Date {
    return new Date(this.currentMs);
  }

  public setTime(ms: number): void {
    this.currentMs = ms;
  }

  public advanceMs(ms: number): void {
    this.currentMs += ms;
  }

  public advanceSeconds(seconds: number): void {
    this.currentMs += seconds * 1000;
  }

  public localDate(ms?: number): string {
    const d = new Date(ms !== undefined ? ms : this.currentMs);
    return formatLocalDate(d);
  }
}

