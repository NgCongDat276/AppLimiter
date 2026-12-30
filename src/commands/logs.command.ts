import fs from 'node:fs';
import { Logger } from '../utils/logger.js';
import { paginateLines } from '../utils/pager.js';

export interface LogsCommandOptions {
  lines?: string;
  level?: string;
  oldest?: boolean;
  pager?: boolean;
}

export interface ReadLogLinesOptions {
  lines?: number;
  level?: string;
  oldest?: boolean;
}

/**
 * Read, filter, order, and slice log lines from the given log file.
 */
export function readLogLines(logFilePath: string, options: ReadLogLinesOptions = {}): string[] {
  if (!fs.existsSync(logFilePath)) {
    return [];
  }

  const content = fs.readFileSync(logFilePath, 'utf8');
  let entries = content.split(/\r?\n/).filter((line) => line.length > 0);

  if (options.level) {
    const targetLevel = `[${options.level.trim().toUpperCase()}]`;
    entries = entries.filter((line) => line.includes(targetLevel));
  }

  if (options.lines !== undefined && options.lines > 0) {
    // Keep the N most recent entries regardless of sort order
    entries = entries.slice(-options.lines);
  }

  if (!options.oldest) {
    entries = [...entries].reverse();
  }

  return entries;
}

/**
 * Apply ANSI colors to timestamp and log level tokens for TTY readability.
 */
export function formatLogLine(line: string, useColor: boolean): string {
  if (!useColor) {
    return line;
  }

  return line
    .replace(/^(\[[^\]]+\])/, '\x1b[90m$1\x1b[0m')
    .replace(/\[ERROR\]/, '\x1b[31m[ERROR]\x1b[0m')
    .replace(/\[WARN\]/, '\x1b[33m[WARN]\x1b[0m')
    .replace(/\[INFO\]/, '\x1b[36m[INFO]\x1b[0m');
}

export async function handleLogsCommand(options: LogsCommandOptions = {}): Promise<void> {
  try {
    let limit: number | undefined;
    if (options.lines !== undefined) {
      const parsed = Number(options.lines);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        console.error('✗ Error: --lines must be a positive integer (e.g. -n 50).');
        process.exit(1);
      }
      limit = parsed;
    }

    const logger = new Logger();
    const logFilePath = logger.getLogFilePath();

    if (!fs.existsSync(logFilePath)) {
      console.log('No log file found yet.');
      console.log(`Expected path: ${logFilePath}`);
      console.log('Start the monitor with "app-limit start" to generate logs.');
      return;
    }

    const lines = readLogLines(logFilePath, {
      lines: limit,
      level: options.level,
      oldest: options.oldest,
    });

    if (lines.length === 0) {
      console.log('No matching log entries found.');
      console.log(`Log file: ${logFilePath}`);
      return;
    }

    const useColor = Boolean(process.stdout.isTTY);
    const formatted = lines.map((line) => formatLogLine(line, useColor));

    if (options.pager === false) {
      process.stdout.write(formatted.join('\n') + '\n');
      return;
    }

    await paginateLines(formatted);
  } catch (err: unknown) {
    console.error(`✗ Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
