/**
 * Local-calendar date helpers (plan section 3.3 / 3.4).
 *
 * All "which day is it" decisions use the machine's LOCAL calendar (Windows time zone),
 * never UTC. Elapsed time is always measured separately in milliseconds.
 */

/**
 * Format a timestamp as 'YYYY-MM-DD' in machine local time.
 */
export function getLocalDate(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Epoch ms of local 00:00 of the day containing `ms`.
 */
export function startOfLocalDayMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

/**
 * Epoch ms of the next local 00:00 strictly after the day containing `ms`.
 * Uses calendar arithmetic (not +24h) so DST days of 23h/25h are handled.
 */
export function nextLocalMidnightMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

export interface DaySegment {
  date: string; // 'YYYY-MM-DD'
  startMs: number;
  endMs: number;
  seconds: number;
}

/**
 * Split the interval [startMs, endMs) at every local midnight it crosses.
 * Example: 23:59:59 -> 00:00:01 gives [{old day, 1s}, {new day, 1s}].
 * Returns [] for empty or negative intervals (e.g. clock moved backwards).
 */
export function splitAcrossMidnight(startMs: number, endMs: number): DaySegment[] {
  if (!(endMs > startMs)) {
    return [];
  }

  const segments: DaySegment[] = [];
  let cursor = startMs;

  while (cursor < endMs) {
    const boundary = Math.min(nextLocalMidnightMs(cursor), endMs);
    segments.push({
      date: getLocalDate(cursor),
      startMs: cursor,
      endMs: boundary,
      seconds: (boundary - cursor) / 1000,
    });
    cursor = boundary;
  }

  return segments;
}

/**
 * Seconds of [startMs, endMs) that fall on local date `date`.
 */
export function secondsOnDate(startMs: number, endMs: number, date: string): number {
  return splitAcrossMidnight(startMs, endMs)
    .filter((s) => s.date === date)
    .reduce((sum, s) => sum + s.seconds, 0);
}
