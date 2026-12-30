import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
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

/**
 * Verify if a lock file represents an actually running monitor instance.
 * Protects against PID recycling across system reboot or by unrelated processes (e.g. dllhost.exe).
 */
export function isMonitorLockActive(lock: LockInfo): boolean {
  if (!lock || lock.pid <= 0) return false;

  // 1. Check if the lock was created before the current OS boot time
  if (typeof os.uptime === 'function' && typeof lock.startedAt === 'number') {
    const bootTimeMs = Date.now() - os.uptime() * 1000;
    // With 10s grace margin for clock adjustments
    if (lock.startedAt < bootTimeMs - 10_000) {
      return false; // Stale lock carried over across reboot
    }
  }

  // 2. Check if PID is alive at OS level
  if (!isProcessAlive(lock.pid)) {
    return false;
  }

  // 3. On Windows, verify process executable name is node or app-limit
  if (process.platform === 'win32') {
    try {
      const output = execFileSync('tasklist', ['/FI', `PID eq ${lock.pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1000,
      });
      const firstLine = output.trim().split('\r\n')[0] || '';
      if (!firstLine || firstLine.startsWith('"INFO:') || firstLine.startsWith('INFO:')) {
        return false;
      }
      const match = firstLine.match(/^"([^"]+)"/);
      const exeName = match ? match[1].toLowerCase() : '';
      if (exeName && !exeName.includes('node') && !exeName.includes('app-limit')) {
        return false; // PID was reused by another Windows application (e.g. dllhost.exe)
      }
    } catch {
      // Fallback to isProcessAlive if tasklist fails
    }
  }

  return true;
}

/**
 * Check whether a process command line corresponds to an AppLimiter monitor `start` invocation.
 */
export function isMonitorCommandLine(commandLine: string): boolean {
  if (!commandLine) return false;
  return /(?:^|[\s"'\\/])(?:cli\.(?:js|ts)|app-limit(?:er)?)["']?\s+start(?:\s|$)/i.test(commandLine);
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

  public getStopSignalFilePath(): string {
    if (process.env.APP_LIMITER_STOP_SIGNAL_PATH) {
      return process.env.APP_LIMITER_STOP_SIGNAL_PATH;
    }
    const dir = path.dirname(this.lockFilePath);
    return path.join(dir, 'monitor.stop');
  }

  /**
   * Request running monitor to stop gracefully via stop-signal file.
   * Works across different Windows integrity levels (standard user <-> elevated admin).
   */
  public signalStop(targetPid?: number): void {
    const stopFile = this.getStopSignalFilePath();
    const dir = path.dirname(stopFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const data = {
      pid: targetPid ?? 0,
      requestedAt: Date.now(),
      requestedAtIso: new Date().toISOString(),
    };
    try {
      fs.writeFileSync(stopFile, JSON.stringify(data, null, 2), 'utf8');
    } catch {
      // Ignore write failure
    }
  }

  /**
   * Check if a graceful stop signal has been sent for this process.
   */
  public hasStopSignal(myPid: number): boolean {
    const stopFile = this.getStopSignalFilePath();
    try {
      if (!fs.existsSync(stopFile)) {
        return false;
      }
      const raw = fs.readFileSync(stopFile, 'utf8');
      const data = JSON.parse(raw);
      if (typeof data?.pid === 'number') {
        // pid 0 means stop any running monitor instance
        return data.pid === 0 || data.pid === myPid;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Remove any pending stop signal file.
   */
  public clearStopSignal(): void {
    const stopFile = this.getStopSignalFilePath();
    try {
      if (fs.existsSync(stopFile)) {
        fs.unlinkSync(stopFile);
      }
    } catch {
      // Ignore
    }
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

    if (isMonitorLockActive(lock)) {
      const now = Date.now();
      const uptime = Math.max(0, Math.floor((now - lock.startedAt) / 1000));
      return {
        isRunning: true,
        lockInfo: lock,
        uptimeSeconds: uptime,
      };
    }

    // Stale lock: process is no longer running or belongs to unrelated process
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
      if (existing.pid !== process.pid && isMonitorLockActive(existing)) {
        return {
          acquired: false,
          existingLock: existing,
          error: `Another monitor instance is already running (PID: ${existing.pid}, started: ${existing.startedAtIso})`,
        };
      }
      // If process is dead, rebooted, or stale, we can overwrite the stale lock file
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
   * Find running monitor process PIDs by inspecting OS process command lines.
   * Useful as a fallback when monitor.lock is missing or stale.
   */
  public findRunningMonitorPids(): number[] {
    const pids: number[] = [];
    try {
      if (process.platform === 'win32') {
        const psScript =
          'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ForEach-Object { if ($_.CommandLine) { "$($_.ProcessId)|$($_.CommandLine)" } }';
        const output = execFileSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', psScript],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }
        );
        for (const line of output.split(/\r?\n/)) {
          const sepIndex = line.indexOf('|');
          if (sepIndex <= 0) continue;
          const pid = Number(line.slice(0, sepIndex).trim());
          const cmdLine = line.slice(sepIndex + 1);
          if (pid > 0 && pid !== process.pid && isMonitorCommandLine(cmdLine)) {
            pids.push(pid);
          }
        }
      } else {
        const output = execFileSync('ps', ['-eo', 'pid=,args='], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 2000,
        });
        for (const line of output.split(/\r?\n/)) {
          const match = line.trim().match(/^(\d+)\s+(.*)$/);
          if (!match) continue;
          const pid = Number(match[1]);
          const cmdLine = match[2];
          if (pid > 0 && pid !== process.pid && isMonitorCommandLine(cmdLine)) {
            pids.push(pid);
          }
        }
      }
    } catch {
      // Ignore process enumeration errors
    }
    return pids;
  }

  /**
   * Broadcast a stop signal (pid: 0) and wait briefly to see if a running monitor
   * (including an elevated process whose command line is hidden) consumes it and shuts down.
   */
  public async stopViaBroadcastSignal(timeoutMs = 1500): Promise<boolean> {
    const stopFile = this.getStopSignalFilePath();
    this.signalStop(0);

    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (!fs.existsSync(stopFile)) {
        return true;
      }
    }

    this.clearStopSignal();
    return false;
  }

  /**
   * Terminate a running monitor process by PID using lock status.
   */
  public async stopRunningInstance(timeoutMs = 4000): Promise<{ stopped: boolean; error?: string }> {
    const status = this.getStatus();
    if (!status.isRunning || !status.lockInfo) {
      // Clean up stale lock and stop signal if left behind
      this.clearStopSignal();
      if (fs.existsSync(this.lockFilePath)) {
        try {
          fs.unlinkSync(this.lockFilePath);
        } catch {
          // Ignore
        }
      }
      return { stopped: true };
    }

    return this.stopPid(status.lockInfo.pid, timeoutMs);
  }

  /**
   * Terminate a specific monitor process by PID (graceful stop signal first, then force kill).
   */
  public async stopPid(targetPid: number, timeoutMs = 4000): Promise<{ stopped: boolean; error?: string }> {

    try {
      // 1. Signal graceful termination via stop signal file (works cross-integrity on Windows)
      this.signalStop(targetPid);

      // On non-Windows platforms, POSIX SIGINT allows graceful shutdown via signal handler.
      // (On Windows, process.kill with any non-zero signal immediately invokes TerminateProcess)
      if (process.platform !== 'win32') {
        try {
          process.kill(targetPid, 'SIGINT');
        } catch {
          // Fallback or permission check
        }
      }

      // 2. Wait up to timeoutMs for the process to exit cleanly on its own
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (!isProcessAlive(targetPid)) {
          this.clearStopSignal();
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

      // 3. Force terminate if still alive after timeout
      if (isProcessAlive(targetPid)) {
        let killed = false;
        try {
          process.kill(targetPid, 'SIGKILL');
          killed = true;
        } catch {
          killed = false;
        }

        if (!killed && process.platform === 'win32') {
          // Try taskkill on Windows if standard kill doesn't work
          const { execSync } = await import('node:child_process');
          try {
            execSync(`taskkill /PID ${targetPid} /T /F`, { stdio: 'pipe' });
          } catch (taskkillErr: unknown) {
            const errObj = taskkillErr as { stderr?: Buffer | string; stdout?: Buffer | string; message?: string };
            const combinedOutput = `${errObj.stderr?.toString() ?? ''} ${errObj.stdout?.toString() ?? ''} ${errObj.message ?? ''}`;

            // Check if failure is due to Windows UAC / Access Denied (target is elevated process)
            if (combinedOutput.includes('Access is denied') || combinedOutput.includes('EPERM')) {
              // Attempt to end via Task Scheduler in case it was started as AppLimiterMonitor
              try {
                execSync('schtasks /end /tn "AppLimiterMonitor"', { stdio: 'ignore' });
              } catch {
                // Ignore
              }

              await new Promise((resolve) => setTimeout(resolve, 500));
              if (!isProcessAlive(targetPid)) {
                this.clearStopSignal();
                if (fs.existsSync(this.lockFilePath)) {
                  try {
                    fs.unlinkSync(this.lockFilePath);
                  } catch {
                    // Ignore
                  }
                }
                return { stopped: true };
              }

              return {
                stopped: false,
                error: `Process ${targetPid} is running with elevated Administrator privileges. Please run "app-limit stop" from an Administrator Command Prompt or PowerShell, or run "taskkill /F /PID ${targetPid}" as Administrator.`,
              };
            }

            throw taskkillErr;
          }
        }
      }

      // Final check
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (!isProcessAlive(targetPid)) {
        this.clearStopSignal();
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
