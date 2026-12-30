import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import psList from 'ps-list';
import type { CloseProcessResult, ProcessAdapter, ProcessSnapshot } from '../core/types.js';
import { AppRepository } from '../database/app.repository.js';

const execFileAsync = promisify(execFile);

export type PsListFn = () => Promise<Array<{ pid: number; name: string }>>;
export type KillPidFn = (pid: number) => Promise<void>;
export type SleepFn = (ms: number) => Promise<void>;

export const DEFAULT_GRACEFUL_TIMEOUT_MS = 5000;
export const DEFAULT_GRACEFUL_POLL_INTERVAL_MS = 500;

export interface ProcessServiceOptions {
  psListFn?: PsListFn;
  /** Graceful close handler (defaults to Windows `taskkill /PID <pid>` without /F). */
  gracefulKillPidFn?: KillPidFn;
  /** Force-kill handler (defaults to Windows `taskkill /PID <pid> /T /F`). */
  killPidFn?: KillPidFn;
  /** Max time to wait for processes to exit gracefully before force-killing (ms). Set 0 to skip graceful close. */
  gracefulTimeoutMs?: number;
  /** Polling interval while waiting for graceful exit (ms). */
  gracefulPollIntervalMs?: number;
  /** Custom sleep implementation (useful for unit tests). */
  sleepFn?: SleepFn;
}

const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ProcessService implements ProcessAdapter {
  private psListFn: PsListFn;
  private gracefulKillPidFn: KillPidFn;
  private killPidFn: KillPidFn;
  private gracefulTimeoutMs: number;
  private gracefulPollIntervalMs: number;
  private sleepFn: SleepFn;

  constructor(options?: ProcessServiceOptions) {
    this.psListFn = options?.psListFn ?? (psList as unknown as PsListFn);
    this.gracefulKillPidFn = options?.gracefulKillPidFn ?? ProcessService.defaultGracefulKillPid;
    this.killPidFn = options?.killPidFn ?? ProcessService.defaultKillPid;
    // Keep backwards compatibility with unit tests that only inject a custom killPidFn
    const defaultTimeout =
      options?.killPidFn && !options?.gracefulKillPidFn ? 0 : DEFAULT_GRACEFUL_TIMEOUT_MS;
    this.gracefulTimeoutMs = options?.gracefulTimeoutMs ?? defaultTimeout;
    this.gracefulPollIntervalMs = options?.gracefulPollIntervalMs ?? DEFAULT_GRACEFUL_POLL_INTERVAL_MS;
    this.sleepFn = options?.sleepFn ?? defaultSleep;
  }

  /**
   * Request a polite/graceful close using Windows `taskkill /PID <pid>` (no /F).
   * Sends WM_CLOSE to windows so apps can flush state or shut down cleanly.
   * Non-GUI/background helper processes often reject non-forced termination; callers
   * treat those as non-fatal and fall back to force-kill after the grace period.
   */
  public static async defaultGracefulKillPid(pid: number): Promise<void> {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid)]);
    } catch (err: unknown) {
      const error = err as { code?: number | string; stderr?: string; message?: string };
      // 128 = process not found (already exited); 1 = cannot be terminated without /F
      if (
        error.code === 128 ||
        error.code === 1 ||
        (error.stderr && (error.stderr.includes('not found') || error.stderr.includes('/F')))
      ) {
        return;
      }
      throw err;
    }
  }

  /**
   * Default force-kill process implementation using Windows taskkill command.
   * Uses execFile with array arguments to prevent command injection.
   * /PID <pid> /T (kill tree) /F (force)
   */
  public static async defaultKillPid(pid: number): Promise<void> {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F']);
    } catch (err: unknown) {
      const error = err as { code?: number | string; stderr?: string; message?: string };
      // Error code 128 in taskkill means "The process ... was not found" (process already exited)
      if (error.code === 128 || (error.stderr && error.stderr.includes('not found'))) {
        return;
      }
      throw err;
    }
  }

  /**
   * Take a single snapshot of all running processes on the system.
   * Normalizes names to lowercase with .exe extension.
   * Groups multiple PIDs belonging to the same executable name.
   */
  public async getSnapshot(): Promise<ProcessSnapshot> {
    const list = await this.psListFn();
    const runningNames = new Set<string>();
    const pidsByName = new Map<string, number[]>();

    for (const item of list) {
      if (!item.name) continue;
      const normalized = item.name.toLowerCase().endsWith('.exe')
        ? item.name.toLowerCase()
        : `${item.name.toLowerCase()}.exe`;

      runningNames.add(normalized);
      const existing = pidsByName.get(normalized) || [];
      existing.push(item.pid);
      pidsByName.set(normalized, existing);
    }

    return {
      runningNames,
      pidsByName,
      timestampMs: Date.now(),
    };
  }

  /**
   * Check if an app is running. Can use an existing snapshot or take a new one.
   */
  public async isRunning(processName: string, snapshot?: ProcessSnapshot): Promise<boolean> {
    const normalized = AppRepository.normalizeProcessName(processName);
    const snap = snapshot ?? (await this.getSnapshot());
    return snap.runningNames.has(normalized);
  }

  /**
   * Terminate all processes matching the executable name.
   * Attempts a graceful close first (WM_CLOSE via `taskkill /PID <pid>`), waits up to
   * `gracefulTimeoutMs` for processes to exit cleanly, and force-kills only survivors.
   */
  public async closeProcess(processName: string): Promise<CloseProcessResult> {
    const normalized = AppRepository.normalizeProcessName(processName);
    const initialSnapshot = await this.getSnapshot();
    const initialPids = initialSnapshot.pidsByName.get(normalized) || [];

    if (initialPids.length === 0) {
      return {
        success: true,
        closedCount: 0,
        gracefulClosedCount: 0,
        forcedClosedCount: 0,
      };
    }

    let remainingPids = [...initialPids];
    let gracefulClosedCount = 0;

    // Phase 1: Graceful close attempt
    if (this.gracefulTimeoutMs > 0) {
      for (const pid of initialPids) {
        try {
          await this.gracefulKillPidFn(pid);
        } catch {
          // Graceful close errors (e.g. requires /F) are handled in the force-kill phase
        }
      }

      // Poll until processes exit or grace timeout expires
      let waitedMs = 0;
      const pollMs = Math.max(1, this.gracefulPollIntervalMs);
      while (waitedMs < this.gracefulTimeoutMs) {
        const step = Math.min(pollMs, this.gracefulTimeoutMs - waitedMs);
        await this.sleepFn(step);
        waitedMs += step;

        const currentSnap = await this.getSnapshot();
        remainingPids = currentSnap.pidsByName.get(normalized) || [];
        if (remainingPids.length === 0) {
          return {
            success: true,
            closedCount: initialPids.length,
            gracefulClosedCount: initialPids.length,
            forcedClosedCount: 0,
          };
        }
      }

      gracefulClosedCount = Math.max(0, initialPids.length - remainingPids.length);
    }

    // Phase 2: Force-kill any remaining processes
    let forcedClosedCount = 0;
    const errors: string[] = [];

    for (const pid of remainingPids) {
      try {
        await this.killPidFn(pid);
        forcedClosedCount++;
      } catch (err: unknown) {
        const message = (err as Error).message || String(err);
        errors.push(`PID ${pid}: ${message}`);
      }
    }

    const closedCount = gracefulClosedCount + forcedClosedCount;

    if (errors.length > 0) {
      return {
        success: false,
        closedCount,
        gracefulClosedCount,
        forcedClosedCount,
        error: errors.join('; '),
      };
    }

    return {
      success: true,
      closedCount,
      gracefulClosedCount,
      forcedClosedCount,
    };
  }
}
