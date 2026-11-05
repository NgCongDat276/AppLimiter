import fs from 'node:fs';
import path from 'node:path';
import { getDefaultDatabasePath } from '../database/connection.js';

export interface LockInfo {
  pid: number;
  startedAt: number;
  startedAtIso: string;
}

export interface AcquireResult {
  acquired: boolean;
  existingLock?: LockInfo;
  error?: string;
}

export interface MonitorStatusResult {
  isRunning: boolean;
  lockInfo?: LockInfo;
  uptimeSeconds?: number;
}

/**
 * Check if a process with the given PID is alive on Windows/Node.js.
 */
export function isProcessAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    // On Windows, process.kill(pid, 0) tests process existence.
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM means process exists but we lack permission to signal it (it IS alive).
    if (code === 'EPERM') {
      return true;
    }
    // ESRCH means process does not exist.
    return false;
  }
}

export function getDefaultLockFilePath(): string {
  if (process.env.APP_LIMITER_LOCK_PATH) {
    return process.env.APP_LIMITER_LOCK_PATH;
  }
  const dbDir = path.dirname(getDefaultDatabasePath());
  return path.join(dbDir, 'monitor.lock');
}

export class SingletonService {
  private lockFilePath: string;
  private currentLock: LockInfo | null = null;
  private isAcquired = false;

  constructor(lockFilePath?: string) {
    this.lockFilePath = lockFilePath ?? getDefaultLockFilePath();
  }

  public getLockFilePath(): string {
    return this.lockFilePath;
  }

  /**
   * Read existing lock file content if present.
   */
  public readLockFile(): LockInfo | null {
    try {
      if (!fs.existsSync(this.lockFilePath)) {
        return null;
      }
      const raw = fs.readFileSync(this.lockFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (typeof parsed?.pid === 'number' && typeof parsed?.startedAt === 'number') {
        return {
          pid: parsed.pid,
          startedAt: parsed.startedAt,
          startedAtIso: parsed.startedAtIso ?? new Date(parsed.startedAt).toISOString(),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Inspect current monitor running status without modifying lock.
   */
  public getStatus(): MonitorStatusResult {
    const lock = this.readLockFile();
    if (!lock) {
      return { isRunning: false };
    }

    if (isProcessAlive(lock.pid)) {
      const now = Date.now();
      const uptime = Math.max(0, Math.floor((now - lock.startedAt) / 1000));
      return {
        isRunning: true,
        lockInfo: lock,
        uptimeSeconds: uptime,
      };
    }

    // Stale lock: process is no longer running
    return {
      isRunning: false,
      lockInfo: lock,
    };
  }

  /**
   * Try to acquire the singleton lock for the current process.
   * If a previous process died without cleaning up, the stale lock is reclaimed.
   */
  public acquire(): AcquireResult {
    if (this.isAcquired) {
      return { acquired: true, existingLock: this.currentLock ?? undefined };
    }

    const existing = this.readLockFile();
    if (existing) {
      // If the lock is held by another active process (not ourselves)
      if (existing.pid !== process.pid && isProcessAlive(existing.pid)) {
        return {
          acquired: false,
          existingLock: existing,
          error: `Another monitor instance is already running (PID: ${existing.pid}, started: ${existing.startedAtIso})`,
        };
      }
      // If process is dead, we can overwrite the stale lock file
    }

    // Ensure target directory exists
    const dir = path.dirname(this.lockFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const lockData: LockInfo = {
      pid: process.pid,
      startedAt: Date.now(),
      startedAtIso: new Date().toISOString(),
    };

    try {
      fs.writeFileSync(this.lockFilePath, JSON.stringify(lockData, null, 2), 'utf8');
      this.currentLock = lockData;
      this.isAcquired = true;
      return { acquired: true };
    } catch (err: unknown) {
      return {
        acquired: false,
        error: `Failed to write lock file: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Release the singleton lock if held by this process.
   */
  public release(): boolean {
    if (!this.isAcquired) {
      return false;
    }

    try {
      let deleted = false;
      const existing = this.readLockFile();
      // Only delete if the file belongs to this process
      if (existing && existing.pid === process.pid) {
        if (fs.existsSync(this.lockFilePath)) {
          fs.unlinkSync(this.lockFilePath);
          deleted = true;
        }
      }
      this.isAcquired = false;
      this.currentLock = null;
      return deleted;
    } catch {
      return false;
    }
  }

  /**
   * Terminate a running monitor process by PID.
   */
  public async stopRunningInstance(timeoutMs = 3000): Promise<{ stopped: boolean; error?: string }> {
    const status = this.getStatus();
    if (!status.isRunning || !status.lockInfo) {
      // Clean up stale lock if left behind
      if (fs.existsSync(this.lockFilePath)) {
        try {
          fs.unlinkSync(this.lockFilePath);
        } catch {
          // Ignore
        }
      }
      return { stopped: true };
    }

    const targetPid = status.lockInfo.pid;

    try {
      // Attempt graceful SIGINT / SIGTERM on the target PID
      try {
        process.kill(targetPid, 'SIGINT');
      } catch {
        // Fallback or permission check
      }

      // Wait up to timeoutMs for the process to exit
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (!isProcessAlive(targetPid)) {
          if (fs.existsSync(this.lockFilePath)) {
            try {
              fs.unlinkSync(this.lockFilePath);
            } catch {
              // Ignore
            }
          }
          return { stopped: true };
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      // Force terminate if still alive after timeout
      if (isProcessAlive(targetPid)) {
        try {
          process.kill(targetPid, 'SIGKILL');
        } catch {
          // Try taskkill on Windows if standard kill doesn't work
          const { execSync } = await import('node:child_process');
          execSync(`taskkill /PID ${targetPid} /T /F`, { stdio: 'ignore' });
        }
      }

      // Final check
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (!isProcessAlive(targetPid)) {
        if (fs.existsSync(this.lockFilePath)) {
          try {
            fs.unlinkSync(this.lockFilePath);
          } catch {
            // Ignore
          }
        }
        return { stopped: true };
      }

      return { stopped: false, error: `Process ${targetPid} could not be terminated.` };
    } catch (err: unknown) {
      return { stopped: false, error: (err as Error).message };
    }
  }
}
