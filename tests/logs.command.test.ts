import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { readLogLines, formatLogLine } from '../src/commands/logs.command.js';
import { paginateLines, wrapLinesForTerminal } from '../src/utils/pager.js';

describe('logs command & pager', () => {
  let tempDir: string;
  let logFile: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-limiter-logs-test-'));
    logFile = path.join(tempDir, 'app-limiter.log');
    fs.writeFileSync(
      logFile,
      [
        '[2026-11-13 09:00:00.000] [INFO] Monitor started',
        '[2026-11-13 09:30:00.000] [WARN] Approaching limit for chrome.exe',
        '[2026-11-13 10:00:00.000] [ERROR] Failed to close process',
        '[2026-11-13 10:05:00.000] [INFO] DAY_RESET completed',
      ].join('\n') + '\n',
      'utf8'
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns empty array when log file does not exist', () => {
    expect(readLogLines(path.join(tempDir, 'missing.log'))).toEqual([]);
  });

  it('reads log lines newest-first by default (git log style)', () => {
    const lines = readLogLines(logFile);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('DAY_RESET completed');
    expect(lines[3]).toContain('Monitor started');
  });

  it('supports --oldest for chronological order', () => {
    const lines = readLogLines(logFile, { oldest: true });
    expect(lines[0]).toContain('Monitor started');
    expect(lines[3]).toContain('DAY_RESET completed');
  });

  it('filters by log level case-insensitively', () => {
    const warnLines = readLogLines(logFile, { level: 'warn' });
    expect(warnLines).toHaveLength(1);
    expect(warnLines[0]).toContain('[WARN] Approaching limit');
  });

  it('limits to the N most recent lines while preserving chosen order', () => {
    const newestTwo = readLogLines(logFile, { lines: 2 });
    expect(newestTwo).toHaveLength(2);
    expect(newestTwo[0]).toContain('DAY_RESET completed');
    expect(newestTwo[1]).toContain('Failed to close process');

    const oldestOrderTwo = readLogLines(logFile, { lines: 2, oldest: true });
    expect(oldestOrderTwo).toHaveLength(2);
    expect(oldestOrderTwo[0]).toContain('Failed to close process');
    expect(oldestOrderTwo[1]).toContain('DAY_RESET completed');
  });

  it('formats log lines with ANSI colors only when enabled', () => {
    const raw = '[2026-11-13 10:00:00.000] [ERROR] Boom';
    expect(formatLogLine(raw, false)).toBe(raw);
    const colored = formatLogLine(raw, true);
    expect(colored).toContain('\x1b[31m[ERROR]\x1b[0m');
  });

  it('wraps long plain lines to terminal width', () => {
    const wrapped = wrapLinesForTerminal(['abcdefghij'], 4);
    expect(wrapped).toEqual(['abcd', 'efgh', 'ij']);
  });

  it('writes directly to output when stream is not a TTY', async () => {
    const input = new PassThrough() as unknown as NodeJS.ReadStream;
    const output = new PassThrough() as unknown as NodeJS.WriteStream;
    let collected = '';
    output.on('data', (chunk) => {
      collected += chunk.toString();
    });

    await paginateLines(['line 1', 'line 2'], { input, output });
    expect(collected).toBe('line 1\nline 2\n');
  });
});
