import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Logger } from '../src/utils/logger.js';

describe('Logger', () => {
  let tempDir: string;
  let logFile: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-limiter-logger-test-'));
    logFile = path.join(tempDir, 'test.log');
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  });

  it('writes INFO, WARN, and ERROR messages to file', () => {
    const logger = new Logger({ logFilePath: logFile, enableConsole: false });

    logger.info('System initialized');
    logger.warn('Approaching limit');
    logger.error('Failed to close process');

    expect(fs.existsSync(logFile)).toBe(true);
    const content = fs.readFileSync(logFile, 'utf8');

    expect(content).toContain('[INFO] System initialized');
    expect(content).toContain('[WARN] Approaching limit');
    expect(content).toContain('[ERROR] Failed to close process');
  });

  it('rotates log file when exceeding maxSizeBytes', () => {
    // 100 bytes threshold
    const logger = new Logger({ logFilePath: logFile, enableConsole: false, maxSizeBytes: 100 });

    // Write enough bytes to trigger rotation
    for (let i = 0; i < 10; i++) {
      logger.info(`This is a relatively long test log message line number ${i}`);
    }

    const backupFile = `${logFile}.1`;
    expect(fs.existsSync(logFile)).toBe(true);
    expect(fs.existsSync(backupFile)).toBe(true);

    const backupContent = fs.readFileSync(backupFile, 'utf8');
    expect(backupContent.length).toBeGreaterThan(0);
  });
});
