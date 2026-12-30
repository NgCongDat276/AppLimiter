import type { AppRepository } from '../database/app.repository.js';
import type { UsageService } from './usage.service.js';
import type { AppConfig, NotificationAdapter, ProcessAdapter, Clock } from '../core/types.js';
import type { AdvanceUsageResult } from '../core/state-machine.js';
import { formatDuration } from '../core/duration.js';
import { ProcessService } from './process.service.js';
import { SystemClock } from '../core/clock.js';

/** Default warning thresholds before limit is reached: 5 minutes and 1 minute. */
export const DEFAULT_WARNING_THRESHOLDS_SECONDS = [300, 60];

export interface MonitorServiceOptions {
  appRepo: AppRepository;
  usageService: UsageService;
  processAdapter?: ProcessAdapter;
  notificationAdapter?: NotificationAdapter;
  clock?: Clock;
  pollingIntervalMs?: number;
  checkpointIntervalMs?: number;
  /** Minimum interval between repeated PROCESS_CLOSE_FAILED logs for the same app. */
  failureLogThrottleMs?: number;
  /** Warning thresholds in seconds before limit is reached (sorted descending automatically). */
  warningThresholdsSeconds?: number[];
  logger?: MonitorLogger;
}

export interface MonitorLogger {
  log(message: string): void;
  error(message: string): void;
}

export class MonitorService {
  private appRepo: AppRepository;
  private usageService: UsageService;
  private processAdapter: ProcessAdapter;
  private notificationAdapter?: NotificationAdapter;
  private clock: Clock;
  private logger: MonitorLogger;

  private pollingIntervalMs: number;
  private checkpointIntervalMs: number;
  private failureLogThrottleMs: number;
  private warningThresholdsSeconds: number[];
  private lastCloseFailureLogMs = new Map<string, number>();
  private notifiedWarnings = new Map<number, Set<number>>();

  private isRunning = false;
  private isTicking = false;
  private timer: NodeJS.Timeout | null = null;
  private lastCheckpointMs = 0;

  constructor(options: MonitorServiceOptions) {
    this.appRepo = options.appRepo;
    this.usageService = options.usageService;
    this.processAdapter = options.processAdapter ?? new ProcessService();
    this.notificationAdapter = options.notificationAdapter;
    this.clock = options.clock ?? new SystemClock();
    this.pollingIntervalMs = options.pollingIntervalMs ?? 1000;
    this.checkpointIntervalMs = options.checkpointIntervalMs ?? 5000;
    this.failureLogThrottleMs = options.failureLogThrottleMs ?? 60_000;
    this.warningThresholdsSeconds = [...(options.warningThresholdsSeconds ?? DEFAULT_WARNING_THRESHOLDS_SECONDS)]
      .filter((s) => s > 0)
      .sort((a, b) => b - a);
    this.logger = options.logger ?? console;
  }

  /**
   * Run a single monitoring tick.
   * Takes a single snapshot of OS processes, computes elapsed usage,
   * triggers warning notifications, enforces locks, and checkpoints periodically.
   */
  public async tick(): Promise<void> {
    if (this.isTicking) {
      return; // Prevent overlapping tick executions
    }

    this.isTicking = true;
    try {
      const nowMs = this.clock.nowMs();
      const apps = this.appRepo.list().filter((a) => a.enabled);

      if (apps.length === 0) {
        return;
      }

      // Single process snapshot for all apps
      const snapshot = await this.processAdapter.getSnapshot();

      // Record elapsed time for all monitored apps
      const results = this.usageService.recordTick(apps, snapshot.runningNames, nowMs);

      let stateChanged = false;
      for (const app of apps) {
        const result = results.get(app.id);
        if (!result) continue;

        if (result.action !== 'NONE') {
          stateChanged = true;
          this.logEvent(result.action, app.processName, result.newLockedUntilMs);
          // Reset warning state on cycle boundaries (LOCKED, UNLOCKED, DAY_RESET)
          this.notifiedWarnings.delete(app.id);

          if (result.action === 'LOCKED') {
            await this.sendNotification(
              `AppLimiter: ${app.processName} đã hết giờ`,
              `${app.processName} đã đạt giới hạn và bị khóa trong ${formatDuration(app.lockSeconds)}.`
            );
          }
        }

        // Send pre-limit warning notifications while running and not locked
        if (result.newLockedUntilMs === null && snapshot.runningNames.has(app.processName)) {
          await this.checkAndSendWarnings(app, result);
        }

        if (result.shouldCloseProcess) {
          await this.closeApp(app.processName, nowMs);
        }
      }

      // Persist immediately on state transitions; otherwise periodic checkpoint
      if (stateChanged || nowMs - this.lastCheckpointMs >= this.checkpointIntervalMs) {
        this.usageService.checkpoint();
        this.lastCheckpointMs = nowMs;
      }
    } finally {
      this.isTicking = false;
    }
  }

  /**
   * Check whether a running app has crossed any remaining-time warning threshold
   * (e.g. 5m, 1m) and send a Windows toast notification once per threshold per cycle.
   */
  private async checkAndSendWarnings(app: AppConfig, result: AdvanceUsageResult): Promise<void> {
    if (!this.notificationAdapter || this.warningThresholdsSeconds.length === 0) {
      return;
    }

    const remainingSeconds = app.limitSeconds - result.newUsedSeconds;
    if (remainingSeconds <= 0) {
      return;
    }

    // Only consider thresholds strictly smaller than the app's configured limit
    const applicableThresholds = this.warningThresholdsSeconds.filter((t) => t < app.limitSeconds);
    if (applicableThresholds.length === 0) {
      return;
    }

    let sent = this.notifiedWarnings.get(app.id);
    if (!sent) {
      sent = new Set<number>();
      this.notifiedWarnings.set(app.id, sent);
    }

    // Find the lowest (most urgent) threshold that has been crossed and not yet sent
    let thresholdToNotify: number | null = null;
    for (const threshold of applicableThresholds) {
      if (remainingSeconds <= threshold && !sent.has(threshold)) {
        thresholdToNotify = threshold;
      }
    }

    if (thresholdToNotify === null) {
      return;
    }

    // Mark this threshold and all larger thresholds as already notified so we don't spam
    for (const threshold of applicableThresholds) {
      if (threshold >= thresholdToNotify) {
        sent.add(threshold);
      }
    }

    const remainingLabel = formatDuration(Math.ceil(remainingSeconds));
    this.logger.log(`[AppLimiter] WARNING_NOTIFIED ${app.processName} (${remainingLabel} remaining)`);

    await this.sendNotification(
      `AppLimiter: ${app.processName} sắp hết giờ`,
      `Còn ${remainingLabel} trước khi ${app.processName} bị đóng. Hãy lưu công việc của bạn!`
    );
  }

  private async sendNotification(title: string, message: string): Promise<void> {
    if (!this.notificationAdapter) {
      return;
    }
    try {
      await this.notificationAdapter.notify(title, message);
    } catch (err: unknown) {
      this.logger.error(`[AppLimiter] NOTIFICATION_FAILED: ${(err as Error).message ?? String(err)}`);
    }
  }

  private logEvent(action: string, processName: string, lockedUntilMs: number | null): void {
    switch (action) {
      case 'LOCKED':
        this.logger.log(
          `[AppLimiter] LOCKED ${processName} until ${new Date(lockedUntilMs ?? 0).toLocaleString()}`
        );
        break;
      case 'UNLOCKED':
        this.logger.log(`[AppLimiter] UNLOCKED ${processName} (new cycle started)`);
        break;
      case 'DAY_RESET':
        this.logger.log(`[AppLimiter] DAY_RESET ${processName} (usage reset, lock cleared)`);
        break;
    }
  }

  /**
   * Close all processes of a locked app. Never throws: failures are logged
   * (throttled to avoid spamming every second) and retried on the next tick.
   */
  private async closeApp(processName: string, nowMs: number): Promise<void> {
    try {
      const res = await this.processAdapter.closeProcess(processName);
      if (res.success) {
        this.lastCloseFailureLogMs.delete(processName);
        if (res.closedCount > 0) {
          if (res.gracefulClosedCount && !res.forcedClosedCount) {
            this.logger.log(
              `[AppLimiter] Closed ${processName} gracefully (${res.gracefulClosedCount} process(es))`
            );
          } else if (res.gracefulClosedCount && res.forcedClosedCount) {
            this.logger.log(
              `[AppLimiter] Closed ${processName} (${res.gracefulClosedCount} graceful, ${res.forcedClosedCount} forced)`
            );
          } else {
            this.logger.log(`[AppLimiter] Closed ${processName} (${res.closedCount} process(es))`);
          }
        }
        return;
      }
      this.logCloseFailure(processName, res.error ?? 'unknown error', nowMs);
    } catch (err: unknown) {
      this.logCloseFailure(processName, (err as Error).message ?? String(err), nowMs);
    }
  }

  private logCloseFailure(processName: string, error: string, nowMs: number): void {
    const last = this.lastCloseFailureLogMs.get(processName);
    if (last !== undefined && nowMs - last < this.failureLogThrottleMs) {
      return;
    }
    this.lastCloseFailureLogMs.set(processName, nowMs);
    const adminTip = error.includes('Access is denied')
      ? ' (Access denied: app runs as Administrator/protected. Run AppLimiter as Administrator or configure Task Scheduler with highest privileges)'
      : '';
    this.logger.error(`[AppLimiter] PROCESS_CLOSE_FAILED ${processName}: ${error}${adminTip}`);
  }

  /**
   * Start the foreground polling loop.
   */
  public start(): void {
    if (this.isRunning) {
      return;
    }

    this.isRunning = true;
    this.lastCheckpointMs = this.clock.nowMs();

    // Daily reset must not rely on being awake at 00:00: reconcile stale rows on startup.
    const { reset, deleted } = this.usageService.resetStaleUsage(this.lastCheckpointMs);
    if (reset > 0) {
      this.logger.log(`[AppLimiter] DAY_RESET ${reset} app(s) carried over from a previous day`);
    }
    if (deleted > 0) {
      this.logger.log(`[AppLimiter] Removed ${deleted} orphan usage row(s)`);
    }

    const loop = async () => {
      if (!this.isRunning) return;

      try {
        await this.tick();
      } catch (err: unknown) {
        console.error('[MonitorService] Error during tick:', err);
      }

      if (this.isRunning) {
        this.timer = setTimeout(loop, this.pollingIntervalMs);
      }
    };

    // Begin immediately
    loop();
  }

  /**
   * Stop the loop and flush dirty data to database.
   */
  public stop(): void {
    this.isRunning = false;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    // Flush any pending unsaved usage data to SQLite
    this.usageService.checkpoint(true);
  }

  public isMonitoring(): boolean {
    return this.isRunning;
  }
}
