/**
 * Parse duration strings like "30s", "15m", "1h", "1h30m", "1h15m30s" into positive integer seconds.
 * Throws Error if format is invalid or total seconds is <= 0.
 */
export function parseDuration(input: string): number {
  if (!input || typeof input !== 'string') {
    throw new Error('Duration must be a non-empty string (e.g. 30s, 15m, 1h, 1h30m)');
  }

  const trimmed = input.trim().toLowerCase();
  if (trimmed.length === 0) {
    throw new Error('Duration cannot be empty');
  }

  // Regex to match combinations like 1h, 30m, 45s, 1h30m, 1h15m20s
  const regex = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;
  const match = trimmed.match(regex);

  if (!match) {
    throw new Error(`Invalid duration format "${input}". Expected format like 30s, 15m, 1h, or 1h30m.`);
  }

  const hours = match[1] ? parseInt(match[1], 10) : 0;
  const minutes = match[2] ? parseInt(match[2], 10) : 0;
  const seconds = match[3] ? parseInt(match[3], 10) : 0;

  // If none of the units were matched (e.g. empty string or bare numbers)
  if (!match[1] && !match[2] && !match[3]) {
    throw new Error(`Invalid duration format "${input}". Must include unit (h, m, or s).`);
  }

  const totalSeconds = hours * 3600 + minutes * 60 + seconds;

  if (totalSeconds <= 0) {
    throw new Error(`Duration must be greater than 0 seconds (got "${input}").`);
  }

  if (totalSeconds > 30 * 24 * 3600) {
    throw new Error(`Duration too large (max 30 days supported).`);
  }

  return totalSeconds;
}

/**
 * Format seconds into a friendly human-readable string, e.g.:
 * - 3600 -> "1h"
 * - 5400 -> "1h 30m"
 * - 90 -> "1m 30s"
 * - 45 -> "45s"
 * - 0 -> "0m"
 */
export function formatDuration(totalSeconds: number): string {
  const rounded = Math.max(0, Math.round(totalSeconds));
  if (rounded === 0) return '0m';

  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 && hours === 0) parts.push(`${seconds}s`);

  return parts.length > 0 ? parts.join(' ') : '0m';
}
