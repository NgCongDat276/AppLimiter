import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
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

    let nodePath = process.execPath;
    try {
      nodePath = fs.realpathSync(process.execPath);
    } catch {
      // Fallback to process.execPath if realpath fails
    }
    const resolvedCli =
      cliScriptPath ??
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../cli.js');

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

  public getStartupFolderPath(): string {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  }

  public getStartupVbsPath(): string {
    return path.join(this.getStartupFolderPath(), 'AppLimiter.vbs');
  }

  /**
   * Check if AppLimiter autostart is enabled (via Windows Startup Folder or Task Scheduler).
   */
  public getStatus(): AutostartStatus {
    if (!this.isWindows()) {
      return {
        enabled: false,
        taskName: TASK_NAME,
        details: 'Autostart is only supported on Windows.',
      };
    }

    const startupVbs = this.getStartupVbsPath();
    const isStartupFilePresent = fs.existsSync(startupVbs);

    let isTaskSchedulerPresent = false;
    let isElevated = false;
    let details: string | undefined;

    try {
      const output = execSync(`schtasks /query /tn "${TASK_NAME}" /fo LIST /v`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      isTaskSchedulerPresent = true;
      isElevated = output.includes('HighestAvailable') || output.includes('HIGHEST');
      details = output.trim();
    } catch {
      // Not in Task Scheduler
    }

    if (isStartupFilePresent || isTaskSchedulerPresent) {
      const methods: string[] = [];
      if (isTaskSchedulerPresent) {
        methods.push(
          `Task Scheduler task "${TASK_NAME}" (${isElevated ? 'Administrator / Highest privileges' : 'Standard User privileges'})`
        );
      }
      if (isStartupFilePresent) {
        methods.push(`Windows Startup folder (${startupVbs})`);
      }
      return {
        enabled: true,
        taskName: TASK_NAME,
        details: `Enabled via ${methods.join(' and ')}`,
      };
    }

    return {
      enabled: false,
      taskName: TASK_NAME,
    };
  }

  /**
   * Enable autostart on Windows logon.
   * Uses Windows Startup folder (requires zero administrator rights) and optionally Task Scheduler.
   */
  public enable(cliScriptPath?: string): { success: boolean; message: string } {
    if (!this.isWindows()) {
      return { success: false, message: 'Autostart is only supported on Windows.' };
    }

    try {
      const { vbsPath } = this.generateLaunchers(cliScriptPath);

      // 1. Attempt Task Scheduler registration with highest privileges first (Administrator)
      let taskRegistered = false;
      let isElevated = false;
      const actionCmd = `wscript.exe "${vbsPath}"`;

      try {
        execSync(`schtasks /create /tn "${TASK_NAME}" /tr "${actionCmd}" /sc onlogon /f /rl highest`, {
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        taskRegistered = true;
        isElevated = true;
      } catch {
        // Fallback: try Task Scheduler with limited privileges
        try {
          execSync(`schtasks /create /tn "${TASK_NAME}" /tr "${actionCmd}" /sc onlogon /f /rl limited`, {
            stdio: ['ignore', 'pipe', 'ignore'],
          });
          taskRegistered = true;
        } catch {
          // Task Scheduler unavailable or not permitted
        }
      }

      // 2. Setup Startup folder if Task Scheduler failed, or clean it up if Task Scheduler highest succeeded
      const startupVbs = this.getStartupVbsPath();
      if (taskRegistered && isElevated) {
        if (fs.existsSync(startupVbs)) {
          try {
            fs.unlinkSync(startupVbs);
          } catch {
            // Ignore
          }
        }
      } else {
        const startupFolder = this.getStartupFolderPath();
        if (!fs.existsSync(startupFolder)) {
          fs.mkdirSync(startupFolder, { recursive: true });
        }
        fs.copyFileSync(vbsPath, startupVbs);
      }

      let methodMsg = '';
      if (isElevated) {
        methodMsg = 'Windows Task Scheduler (Administrator / Highest privileges)';
      } else if (taskRegistered) {
        methodMsg = 'Windows Task Scheduler (Standard User privileges) and Startup folder';
      } else {
        methodMsg = 'Windows user Startup folder (Standard User privileges)';
      }

      return {
        success: true,
        message: `Successfully enabled autostart via ${methodMsg}.`,
      };
    } catch (err: unknown) {
      return {
        success: false,
        message: `Failed to enable autostart: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Disable autostart by cleaning up Startup folder and Task Scheduler.
   */
  public disable(): { success: boolean; message: string } {
    if (!this.isWindows()) {
      return { success: false, message: 'Autostart is only supported on Windows.' };
    }

    let cleaned = false;

    // 1. Remove from Windows Startup folder
    try {
      const startupVbs = this.getStartupVbsPath();
      if (fs.existsSync(startupVbs)) {
        fs.unlinkSync(startupVbs);
        cleaned = true;
      }
    } catch {
      // Ignore
    }

    // 2. Remove from Task Scheduler
    try {
      execSync(`schtasks /delete /tn "${TASK_NAME}" /f`, {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      cleaned = true;
    } catch {
      // Ignore
    }

    return {
      success: true,
      message: cleaned
        ? 'Autostart has been disabled successfully.'
        : `Autostart was not found or already disabled.`,
    };
  }
}
