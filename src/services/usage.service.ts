import type { AppConfig, AppUsage, AppStatusInfo, Clock } from '../core/types.js';
import {
  calculateElapsedUsage,
  resolveAppStatus,
  type AdvanceUsageResult,
  DEFAULT_MAX_GAP_MS,
} from '../core/state-machine.js';
import { SystemClock } from '../core/clock.js';
import { AppRepository } from '../database/app.repository.js';
import type { UsageRepository } from '../database/usage.repository.js';

export interface AppSessionState {
  appId: number;
  lastSampleTimeMs: number | null;
  lastWasRunning: boolean;
  usage: AppUsage;
  isDirty: boolean;
}

export class UsageService {
  private sessions = new Map<number, AppSessionState>();

  constructor(
    private usageRepo: UsageRepository,
    private clock: Clock = new SystemClock(),
    private maxGapMs: number = DEFAULT_MAX_GAP_MS
  ) {}

  /**
   * Run once when the monitor starts: reset rows left over from a previous day
   * (e.g. monitor off at 23:00, restarted at 08:00 the next day — TC-08) and drop orphans.
   */
  public resetStaleUsage(nowMs?: number): { reset: number; deleted: number } {
    const currentNow = nowMs ?? this.clock.nowMs();
    this.sessions.clear();
    return this.usageRepo.resetStaleUsage(this.clock.localDate(currentNow), currentNow);
  }

  /**
   * Initialize or retrieve in-memory session for a given app.
   */
  public getOrCreateSession(config: AppConfig, nowMs?: number): AppSessionState {
    const currentNow = nowMs ?? this.clock.nowMs();
    const todayDate = this.clock.localDate(currentNow);

    let session = this.sessions.get(config.id);
    if (!session) {
      const usage = this.usageRepo.getOrCreateTodayUsage(config.id, todayDate, currentNow);
      session = {
        appId: config.id,
        lastSampleTimeMs: null,
        lastWasRunning: false,
        usage,
        isDirty: false,
      };
      this.sessions.set(config.id, session);
    }

    return session;
  }

  /**
   * Process a single monitor tick for a list of app configurations.
   * Compares currently running process names against monitored apps.
   */
  public recordTick(
    configs: AppConfig[],
    runningNames: Set<string>,
    nowMs?: number
  ): Map<number, AdvanceUsageResult> {
    const currentNow = nowMs ?? this.clock.nowMs();
    const results = new Map<number, AdvanceUsageResult>();

    // Drop sessions of apps that were removed/disabled since the last tick (TC-12),
    // so we stop tracking them and never upsert usage for a deleted app (FK violation).
    const activeIds = new Set(configs.map((c) => c.id));
    for (const appId of this.sessions.keys()) {
      if (!activeIds.has(appId)) {
        this.sessions.delete(appId);
      }
    }

    for (const config of configs) {
      const normalizedName = AppRepository.normalizeProcessName(config.processName);
      const isRunning = runningNames.has(normalizedName);
      const session = this.getOrCreateSession(config, currentNow);

      const result = calculateElapsedUsage({
        config,
        currentUsage: session.usage,
        isRunning,
        lastSampleTimeMs: session.lastSampleTimeMs,
        lastWasRunning: session.lastWasRunning,
        currentNowMs: currentNow,
        maxGapMs: this.maxGapMs,
      });

      // Update in-memory session
      if (
        result.elapsedSecondsAdded > 0 ||
        result.isDateChanged ||
        result.action !== 'NONE' ||
        session.usage.usedSeconds !== result.newUsedSeconds ||
        session.usage.lockedUntilMs !== result.newLockedUntilMs
      ) {
        session.usage = {
          ...session.usage,
          usageDate: result.newUsageDate,
          usedSeconds: result.newUsedSeconds,
          lockedUntilMs: result.newLockedUntilMs,
          updatedAtMs: currentNow,
        };
        session.isDirty = true;
      }

      session.lastSampleTimeMs = currentNow;
      session.lastWasRunning = isRunning;

      results.set(config.id, result);
    }

    return results;
  }

  /**
   * Flush dirty in-memory usage states to the SQLite database.
   */
  public checkpoint(force = false): number {
    let savedCount = 0;
    const nowMs = this.clock.nowMs();

    for (const session of this.sessions.values()) {
      if (session.isDirty || force) {
        try {
          this.usageRepo.updateUsage(
            session.appId,
            session.usage.usedSeconds,
            session.usage.lockedUntilMs,
            session.usage.usageDate,
            nowMs
          );
          session.isDirty = false;
          savedCount++;
        } catch (err: unknown) {
          // App may have been removed by the CLI between ticks: forget its session.
          const message = (err as Error).message ?? String(err);
          if (message.includes('FOREIGN KEY')) {
            this.sessions.delete(session.appId);
            continue;
          }
          throw err;
        }
      }
    }

    return savedCount;
  }

  /**
   * Get user-facing status information for an app.
   */
  public getStatusInfo(config: AppConfig, isRunning: boolean, nowMs?: number): AppStatusInfo {
    const currentNow = nowMs ?? this.clock.nowMs();
    const todayDate = this.clock.localDate(currentNow);

    const session = this.sessions.get(config.id);
    const usage = session ? session.usage : this.usageRepo.getUsage(config.id);

    return resolveAppStatus(config, usage, isRunning, currentNow, todayDate);
  }

  /**
   * Get status info for a collection of apps.
   */
  public getAllStatusInfos(
    configs: AppConfig[],
    runningNames: Set<string>,
    nowMs?: number
  ): AppStatusInfo[] {
    return configs.map((config) => {
      const normalized = AppRepository.normalizeProcessName(config.processName);
      const isRunning = runningNames.has(normalized);
      return this.getStatusInfo(config, isRunning, nowMs);
    });
  }

  public getSession(appId: number): AppSessionState | undefined {
    return this.sessions.get(appId);
  }

  public hasPendingChanges(): boolean {
    for (const session of this.sessions.values()) {
      if (session.isDirty) return true;
    }
    return false;
  }
}

