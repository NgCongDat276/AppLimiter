import type { AppConfig, AppUsage, AppStatus, AppStatusInfo } from './types.js';
import { formatLocalDate } from './clock.js';

export const DEFAULT_MAX_GAP_MS = 3000; // Intervals > 3s indicate sleep/suspension in 1s polling

export interface AdvanceUsageInput {
  config: AppConfig;
  currentUsage: AppUsage;
  isRunning: boolean;
  lastSampleTimeMs: number | null;
  lastWasRunning: boolean;
  currentNowMs: number;
  maxGapMs?: number;
}

export interface AdvanceUsageResult {
  newUsedSeconds: number;
  newLockedUntilMs: number | null;
  newUsageDate: string;
  isDateChanged: boolean;
  elapsedSecondsAdded: number;
  wasGapIgnored: boolean;
  action: UsageAction;
  /**
   * True when the monitor must close the app's processes:
   * either the limit was just reached (LOCKED) or the app is running while still locked.
   */
  shouldCloseProcess: boolean;
}

export type UsageAction = 'NONE' | 'DAY_RESET' | 'UNLOCKED' | 'LOCKED';

/**
 * Apply the limit rule: once usedSeconds >= limitSeconds (and not already locked),
 * transition to LOCKED with lockedUntil = now + lockSeconds and request a process close.
 */
function applyLimitRule(
  result: Omit<AdvanceUsageResult, 'shouldCloseProcess'>,
  config: AppConfig,
  isRunning: boolean,
  nowMs: number
): AdvanceUsageResult {
  if (result.newLockedUntilMs === null && result.newUsedSeconds >= config.limitSeconds) {
    return {
      ...result,
      newUsedSeconds: config.limitSeconds,
      newLockedUntilMs: nowMs + config.lockSeconds * 1000,
      action: 'LOCKED',
      shouldCloseProcess: isRunning,
    };
  }
  return { ...result, shouldCloseProcess: false };
}

/**
 * Determine the user-facing status and remaining times for an application.
 */
export function resolveAppStatus(
  config: AppConfig,
  usage: AppUsage | null,
  isRunning: boolean,
  nowMs: number,
  todayDate: string
): AppStatusInfo {
  // If usage record is from a previous day, treat it as reset for today
  const effectiveUsage: AppUsage =
    usage && usage.usageDate === todayDate
      ? usage
      : {
          appId: config.id,
          usageDate: todayDate,
          usedSeconds: 0,
          lockedUntilMs: null,
          updatedAtMs: nowMs,
        };

  const isLocked = effectiveUsage.lockedUntilMs !== null && nowMs < effectiveUsage.lockedUntilMs;

  let status: AppStatus;
  let remainingLockSeconds = 0;
  let remainingUsageSeconds = 0;

  if (isLocked) {
    status = 'LOCKED';
    remainingLockSeconds = Math.max(0, Math.ceil((effectiveUsage.lockedUntilMs! - nowMs) / 1000));
    remainingUsageSeconds = 0;
  } else {
    status = isRunning ? 'RUNNING' : 'AVAILABLE';
    remainingUsageSeconds = Math.max(0, Math.round(config.limitSeconds - effectiveUsage.usedSeconds));
    remainingLockSeconds = 0;
  }

  return {
    config,
    usage: effectiveUsage,
    status,
    remainingUsageSeconds,
    remainingLockSeconds,
  };
}

/**
 * Pure function to calculate usage advance and transitions for an application.
 */
export function calculateElapsedUsage(input: AdvanceUsageInput): AdvanceUsageResult {
  const {
    config,
    currentUsage,
    isRunning,
    lastSampleTimeMs,
    lastWasRunning,
    currentNowMs,
    maxGapMs = DEFAULT_MAX_GAP_MS,
  } = input;

  const currentDateStr = formatLocalDate(new Date(currentNowMs));
  const isDateChanged = currentUsage.usageDate !== currentDateStr;

  // 1. Check if date changed (00:00 midnight reset rule)
  if (isDateChanged) {
    const curDateObj = new Date(currentNowMs);
    const midnightMs = new Date(
      curDateObj.getFullYear(),
      curDateObj.getMonth(),
      curDateObj.getDate(),
      0,
      0,
      0,
      0
    ).getTime();

    let postMidnightSeconds = 0;
    if (isRunning && lastWasRunning && lastSampleTimeMs !== null) {
      const deltaFromMidnight = currentNowMs - midnightMs;
      if (deltaFromMidnight > 0 && deltaFromMidnight <= maxGapMs) {
        postMidnightSeconds = deltaFromMidnight / 1000;
      }
    }

    // Day reset has priority over any lock from the previous day (plan sections 3.3, 3.6).
    // applyLimitRule only re-locks if the new day's few seconds already reach a tiny limit.
    return applyLimitRule(
      {
        newUsedSeconds: postMidnightSeconds,
        newLockedUntilMs: null,
        newUsageDate: currentDateStr,
        isDateChanged: true,
        elapsedSecondsAdded: postMidnightSeconds,
        wasGapIgnored: false,
        action: 'DAY_RESET',
      },
      config,
      isRunning,
      currentNowMs
    );
  }

  // 2. Check if currently locked
  const isLocked = currentUsage.lockedUntilMs !== null && currentNowMs < currentUsage.lockedUntilMs;
  if (isLocked) {
    // While locked, no usage time is accumulated; a running app must be closed again.
    return {
      newUsedSeconds: currentUsage.usedSeconds,
      newLockedUntilMs: currentUsage.lockedUntilMs,
      newUsageDate: currentUsage.usageDate,
      isDateChanged: false,
      elapsedSecondsAdded: 0,
      wasGapIgnored: false,
      action: 'NONE',
      shouldCloseProcess: isRunning,
    };
  }


  // 3. Check if lock just expired (same day): clear lock and start a fresh cycle at 0.
  let lockedUntilMs = currentUsage.lockedUntilMs;
  let action: UsageAction = 'NONE';
  let baseUsedSeconds = currentUsage.usedSeconds;
  // Usage may only be counted from this point on (never during the lock period).
  let countFromMs = lastSampleTimeMs;

  if (lockedUntilMs !== null && currentNowMs >= lockedUntilMs) {
    if (countFromMs !== null) {
      countFromMs = Math.max(countFromMs, lockedUntilMs);
    }
    lockedUntilMs = null;
    baseUsedSeconds = 0; // Reset usedSeconds to 0 for the new cycle
    action = 'UNLOCKED';
  }

  const base = {
    newUsedSeconds: baseUsedSeconds,
    newLockedUntilMs: lockedUntilMs,
    newUsageDate: currentUsage.usageDate,
    isDateChanged: false,
    elapsedSecondsAdded: 0,
    wasGapIgnored: false,
    action,
  };

  // 4. Calculate elapsed time if app is currently running
  if (countFromMs === null || !isRunning) {
    return applyLimitRule(base, config, isRunning, currentNowMs);
  }

  const deltaMs = currentNowMs - countFromMs;

  // Clock moved backwards or no time passed: never produce negative usage (TC-19).
  if (deltaMs <= 0) {
    return applyLimitRule(base, config, isRunning, currentNowMs);
  }

  // Gap detection (e.g. system sleep/suspension)
  if (lastSampleTimeMs !== null && currentNowMs - lastSampleTimeMs > maxGapMs) {
    return applyLimitRule({ ...base, wasGapIgnored: true }, config, isRunning, currentNowMs);
  }

  const elapsedSeconds = deltaMs / 1000;

  return applyLimitRule(
    {
      ...base,
      newUsedSeconds: baseUsedSeconds + elapsedSeconds,
      elapsedSecondsAdded: elapsedSeconds,
    },
    config,
    isRunning,
    currentNowMs
  );
}