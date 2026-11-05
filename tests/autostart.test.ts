import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AutostartService, TASK_NAME } from '../src/services/autostart.service.js';

describe('AutostartService (FR-16)', () => {
  let tempDir: string;
  let service: AutostartService;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-limiter-autostart-test-'));
    service = new AutostartService(tempDir);
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  });

  it('generates VBScript and CMD launcher files', () => {
    const fakeCli = path.join(tempDir, 'fake-cli.js');
    fs.writeFileSync(fakeCli, 'console.log("hello");');

    const { vbsPath, cmdPath } = service.generateLaunchers(fakeCli);

    expect(fs.existsSync(vbsPath)).toBe(true);
    expect(fs.existsSync(cmdPath)).toBe(true);

    const vbsContent = fs.readFileSync(vbsPath, 'utf8');
    const cmdContent = fs.readFileSync(cmdPath, 'utf8');

    expect(vbsContent).toContain('WScript.Shell');
    expect(vbsContent).toContain('start');
    expect(cmdContent).toContain('start');
  });

  it('reports platform support correctly', () => {
    const isWin = os.platform() === 'win32';
    expect(service.isWindows()).toBe(isWin);
  });
});
