import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import psList from 'ps-list';
import type { ProcessAdapter, ProcessSnapshot } from '../core/types.js';
import { AppRepository } from '../database/app.repository.js';

const execFileAsync = promisify(execFile);

export type PsListFn = () => Promise<Array<{ pid: number; name: string }>>;
export type KillPidFn = (pid: number) => Promise<void>;

export class ProcessService implements ProcessAdapter {
  private psListFn: PsListFn;
  private killPidFn: KillPidFn;

  constructor(options?: { psListFn?: PsListFn; killPidFn?: KillPidFn }) {
    this.psListFn = options?.psListFn ?? (psList as unknown as PsListFn);
    this.killPidFn = options?.killPidFn ?? ProcessService.defaultKillPid;
  }

  /**
   * Default kill process implementation using Windows taskkill command.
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
   */
  public async closeProcess(
    processName: string
  ): Promise<{ success: boolean; closedCount: number; error?: string }> {
    const normalized = AppRepository.normalizeProcessName(processName);
    const snapshot = await this.getSnapshot();
    const pids = snapshot.pidsByName.get(normalized) || [];

    if (pids.length === 0) {
      return { success: true, closedCount: 0 };
    }

    let closedCount = 0;
    const errors: string[] = [];

    for (const pid of pids) {
      try {
        await this.killPidFn(pid);
        closedCount++;
      } catch (err: unknown) {
        const message = (err as Error).message || String(err);
        errors.push(`PID ${pid}: ${message}`);
      }
    }

    if (errors.length > 0) {
      return {
        success: false,
        closedCount,
        error: errors.join('; '),
      };
    }

    return {
      success: true,
      closedCount,
    };
  }
}
