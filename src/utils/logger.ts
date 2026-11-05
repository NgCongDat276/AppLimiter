import fs from 'node:fs';
import path from 'node:path';
import { getDefaultDatabasePath } from '../database/connection.js';
import type { MonitorLogger } from '../services/monitor.service.js';

export interface LoggerOptions {
  logFilePath?: string;
  enableConsole?: boolean;
  maxSizeBytes?: number;
}

const DEFAULT_MAX_LOG_SIZE = 5 * 1024 * 1024; // 5 MB

export function getDefaultLogFilePath(): string {
  if (process.env.APP_LIMITER_LOG_PATH) {
    return process.env.APP_LIMITER_LOG_PATH;
  }
  const dbDir = path.dirname(getDefaultDatabasePath());
  return path.join(dbDir, 'logs', 'app-limiter.log');
}

export class Logger implements MonitorLogger {
  private logFilePath: string;
  private enableConsole: boolean;
  private maxSizeBytes: number;

  constructor(options: LoggerOptions = {}) {
    this.logFilePath = options.logFilePath ?? getDefaultLogFilePath();
    this.enableConsole = options.enableConsole ?? true;
    this.maxSizeBytes = options.maxSizeBytes ?? DEFAULT_MAX_LOG_SIZE;
  }

  public getLogFilePath(): string {
    return this.logFilePath;
  }

  private formatTimestamp(): string {
    const d = new Date();
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    const y = d.getFullYear();
    const m = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    const h = pad(d.getHours());
    const min = pad(d.getMinutes());
    const s = pad(d.getSeconds());
    const ms = pad(d.getMilliseconds(), 3);
    return `${y}-${m}-${day} ${h}:${min}:${s}.${ms}`;
  }

  private rotateIfNeeded(): void {
    try {
      if (!fs.existsSync(this.logFilePath)) {
        return;
      }
      const stats = fs.statSync(this.logFilePath);
      if (stats.size >= this.maxSizeBytes) {
        const backupPath = `${this.logFilePath}.1`;
        if (fs.existsSync(backupPath)) {
          fs.unlinkSync(backupPath);
        }
        fs.renameSync(this.logFilePath, backupPath);
      }
    } catch {
      // Rotation failures should not crash the app
    }
  }

  private writeToFile(level: string, message: string): void {
    try {
      this.rotateIfNeeded();
      const dir = path.dirname(this.logFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const timestamp = this.formatTimestamp();
      const line = `[${timestamp}] [${level}] ${message}\n`;
      fs.appendFileSync(this.logFilePath, line, 'utf8');
    } catch {
      // Fail silently if file system is inaccessible
    }
  }

  public info(message: string): void {
    if (this.enableConsole) {
      console.log(message);
    }
    this.writeToFile('INFO', message);
  }

  public log(message: string): void {
    this.info(message);
  }

  public warn(message: string): void {
    if (this.enableConsole) {
      console.warn(message);
    }
    this.writeToFile('WARN', message);
  }

  public error(message: string): void {
    if (this.enableConsole) {
      console.error(message);
    }
    this.writeToFile('ERROR', message);
  }
}
