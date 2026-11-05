import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getDefaultDatabasePath } from '../database/connection.js';

export const TASK_NAME = 'AppLimiterMonitor';

export interface AutostartStatus {
  enabled: boolean;
  taskName: string;
  command?: string;
  details?: string;
}

export class AutostartService {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir ?? path.dirname(getDefaultDatabasePath());
  }

  public getVbsLauncherPath(): string {
    return path.join(this.baseDir, 'start-background.vbs');
  }

  public getCmdLauncherPath(): string {
    return path.join(this.baseDir, 'start-background.cmd');
  }

  public isWindows(): boolean {
    return os.platform() === 'win32';
  }

  /**
   * Generates runner scripts (VBS for completely hidden background window, CMD for terminal).
   */
  public generateLaunchers(cliScriptPath?: string): { vbsPath: string; cmdPath: string } {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }

    const nodePath = process.execPath;
    const resolvedCli =
      cliScriptPath ??
      path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1')), '../cli.js');

    const vbsPath = this.getVbsLauncherPath();
    const cmdPath = this.getCmdLauncherPath();

    // VBScript hides the console window completely (0 = hide)
    const vbsContent = [
      'Set WshShell = CreateObject("WScript.Shell")',
      `WshShell.Run """${nodePath}"" """ & "${resolvedCli}"" start", 0, False`,
      '',
    ].join('\r\n');

    // CMD batch file for debugging or manual foreground running
    const cmdContent = [
      '@echo off',
      `"${nodePath}" "${resolvedCli}" start`,
      '',
    ].join('\r\n');

    fs.writeFileSync(vbsPath, vbsContent, 'utf8');
    fs.writeFileSync(cmdPath, cmdContent, 'utf8');

    return { vbsPath, cmdPath };
  }

  /**
   * Check if AppLimiter scheduled task exists.
   */
  public getStatus(): AutostartStatus {
    if (!this.isWindows()) {
      return {
        enabled: false,
        taskName: TASK_NAME,
        details: 'Task Scheduler is only supported on Windows.',
      };
    }

    try {
      const output = execSync(`schtasks /query /tn "${TASK_NAME}" /fo LIST`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return {
        enabled: true,
        taskName: TASK_NAME,
        details: output.trim(),
      };
    } catch {
      return {
        enabled: false,
        taskName: TASK_NAME,
      };
    }
  }

  /**
   * Enable autostart by registering a Task Scheduler job to run on user login.
   */
  public enable(cliScriptPath?: string): { success: boolean; message: string } {
    if (!this.isWindows()) {
      return { success: false, message: 'Windows Task Scheduler is only supported on Windows.' };
    }

    try {
      const { vbsPath } = this.generateLaunchers(cliScriptPath);
      const actionCmd = `wscript.exe "${vbsPath}"`;

      // /SC ONLOGON /RL LIMITED ensures standard user permission without UAC prompt
      execSync(`schtasks /create /tn "${TASK_NAME}" /tr "${actionCmd}" /sc onlogon /f /rl limited`, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      return {
        success: true,
        message: `Successfully registered scheduled task "${TASK_NAME}" to run on user logon.`,
      };
    } catch (err: unknown) {
      return {
        success: false,
        message: `Failed to create scheduled task: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Disable autostart by deleting the Task Scheduler job.
   */
  public disable(): { success: boolean; message: string } {
    if (!this.isWindows()) {
      return { success: false, message: 'Windows Task Scheduler is only supported on Windows.' };
    }

    try {
      execSync(`schtasks /delete /tn "${TASK_NAME}" /f`, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return {
        success: true,
        message: `Successfully deleted scheduled task "${TASK_NAME}".`,
      };
    } catch (err: unknown) {
      // If task didn't exist, treat as success/already disabled
      return {
        success: true,
        message: `Autostart task "${TASK_NAME}" was not found or already disabled.`,
      };
    }
  }
}
