import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { SingletonService, isMonitorCommandLine } from '../src/services/singleton.service.js';

describe('SingletonService', () => {
  let tempDir: string;
  let lockFilePath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-limiter-lock-test-'));
    lockFilePath = path.join(tempDir, 'test-monitor.lock');
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  });

  it('acquires lock when no lock file exists', () => {
    const service = new SingletonService(lockFilePath);
    const res = service.acquire();

    expect(res.acquired).toBe(true);
    expect(fs.existsSync(lockFilePath)).toBe(true);

    const lock = service.readLockFile();
    expect(lock).not.toBeNull();
    expect(lock?.pid).toBe(process.pid);

    service.release();
    expect(fs.existsSync(lockFilePath)).toBe(false);
  });

  it('rejects acquire when another active process holds the lock', () => {
    const service1 = new SingletonService(lockFilePath);
    const res1 = service1.acquire();
    expect(res1.acquired).toBe(true);

    // Simulate another process with current PID + 0 (which is active)
    // Here service2 in same process: service2 will see current process PID,
    // so let's mock another alive PID or check with different instance
    // Let's write a file with process.pid (alive)
    const service2 = new SingletonService(lockFilePath);
    // Since service1 acquired with process.pid, service2 checks existing.pid !== process.pid:
    // If we pretend the lock was held by another PID that is alive (e.g. process.ppid or 4 for System or current process)
    const foreignAlivePid = process.ppid; // Parent PID is always alive while test is running!
    fs.writeFileSync(
      lockFilePath,
      JSON.stringify({ pid: foreignAlivePid, startedAt: Date.now() - 5000, startedAtIso: new Date().toISOString() })
    );

    const res2 = service2.acquire();
    expect(res2.acquired).toBe(false);
    expect(res2.error).toContain('Another monitor instance is already running');
    expect(res2.existingLock?.pid).toBe(foreignAlivePid);
  });

  it('overwrites stale lock when PID is dead', () => {
    // 99999999 is almost certainly a non-existent PID
    const deadPid = 99999999;
    fs.writeFileSync(
      lockFilePath,
      JSON.stringify({ pid: deadPid, startedAt: Date.now() - 100000, startedAtIso: new Date().toISOString() })
    );

    const service = new SingletonService(lockFilePath);
    const statusBefore = service.getStatus();
    expect(statusBefore.isRunning).toBe(false);
    expect(statusBefore.lockInfo?.pid).toBe(deadPid);

    // Acquire should succeed by reclaiming stale lock
    const res = service.acquire();
    expect(res.acquired).toBe(true);

    const lock = service.readLockFile();
    expect(lock?.pid).toBe(process.pid);

    service.release();
    expect(fs.existsSync(lockFilePath)).toBe(false);
  });

  it('getStatus returns running status and uptime', () => {
    const service = new SingletonService(lockFilePath);
    expect(service.getStatus().isRunning).toBe(false);

    service.acquire();
    const status = service.getStatus();
    expect(status.isRunning).toBe(true);
    expect(status.lockInfo?.pid).toBe(process.pid);
    expect(typeof status.uptimeSeconds).toBe('number');

    service.release();
    expect(service.getStatus().isRunning).toBe(false);
  });

  it('release only deletes file if owned by current process', () => {
    const service = new SingletonService(lockFilePath);
    service.acquire();

    // Change file content to different PID
    fs.writeFileSync(
      lockFilePath,
      JSON.stringify({ pid: 12345, startedAt: Date.now() })
    );

    // Releasing shouldn't delete file if not matching PID
    const released = service.release();
    expect(released).toBe(false);
    expect(fs.existsSync(lockFilePath)).toBe(true);
  });

  it('stopRunningInstance cleans up when not running or dead PID', async () => {
    const service = new SingletonService(lockFilePath);
    const stopResult1 = await service.stopRunningInstance();
    expect(stopResult1.stopped).toBe(true);

    // Stale lock with dead PID
    fs.writeFileSync(
      lockFilePath,
      JSON.stringify({ pid: 99999999, startedAt: Date.now() - 50000 })
    );
    const stopResult2 = await service.stopRunningInstance();
    expect(stopResult2.stopped).toBe(true);
    expect(fs.existsSync(lockFilePath)).toBe(false);
  });

  it('overwrites stale lock when lock timestamp is before system boot time', () => {
    // 10 days ago (definitely before boot time)
    const longAgoTime = Date.now() - 10 * 24 * 3600 * 1000;
    fs.writeFileSync(
      lockFilePath,
      JSON.stringify({ pid: process.pid, startedAt: longAgoTime, startedAtIso: new Date(longAgoTime).toISOString() })
    );

    const service = new SingletonService(lockFilePath);
    expect(service.getStatus().isRunning).toBe(false);

    const res = service.acquire();
    expect(res.acquired).toBe(true);

    service.release();
  });

  it('manages stop signal file lifecycle correctly', () => {
    const service = new SingletonService(lockFilePath);
    const stopSignalPath = service.getStopSignalFilePath();

    expect(fs.existsSync(stopSignalPath)).toBe(false);
    expect(service.hasStopSignal(1234)).toBe(false);

    // Send stop signal for PID 1234
    service.signalStop(1234);
    expect(fs.existsSync(stopSignalPath)).toBe(true);

    // Matching PID should be true
    expect(service.hasStopSignal(1234)).toBe(true);
    // Non-matching PID should be false
    expect(service.hasStopSignal(5678)).toBe(false);

    // Wildcard stop signal (PID 0)
    service.signalStop(0);
    expect(service.hasStopSignal(1234)).toBe(true);
    expect(service.hasStopSignal(5678)).toBe(true);

    // Clear stop signal
    service.clearStopSignal();
    expect(fs.existsSync(stopSignalPath)).toBe(false);
    expect(service.hasStopSignal(1234)).toBe(false);
  });

  it('matches monitor start command lines accurately', () => {
    expect(isMonitorCommandLine('"C:\\nvm4w\\nodejs\\node.exe" "D:\\APPS\\Limiter\\dist\\cli.js" start')).toBe(true);
    expect(isMonitorCommandLine('node D:\\APPS\\Limiter\\src\\cli.ts start')).toBe(true);
    expect(isMonitorCommandLine('app-limit start -b')).toBe(true);

    expect(isMonitorCommandLine('node D:\\APPS\\Limiter\\dist\\cli.js stop')).toBe(false);
    expect(isMonitorCommandLine('node D:\\APPS\\Limiter\\dist\\cli.js monitor-status')).toBe(false);
    expect(isMonitorCommandLine('node D:\\APPS\\Limiter\\dist\\cli.js autostart status')).toBe(false);
    expect(isMonitorCommandLine('')).toBe(false);
  });

  it('stopViaBroadcastSignal returns true when stop signal is consumed and false on timeout', async () => {
    const service = new SingletonService(lockFilePath);
    const stopSignalPath = service.getStopSignalFilePath();

    // Case 1: Timeout (no monitor consumes the signal)
    const resultTimeout = await service.stopViaBroadcastSignal(250);
    expect(resultTimeout).toBe(false);
    expect(fs.existsSync(stopSignalPath)).toBe(false);

    // Case 2: Simulated monitor consumes the signal
    const consumerTimer = setTimeout(() => {
      if (fs.existsSync(stopSignalPath)) {
        fs.unlinkSync(stopSignalPath);
      }
    }, 100);
    try {
      const resultConsumed = await service.stopViaBroadcastSignal(1000);
      expect(resultConsumed).toBe(true);
      expect(fs.existsSync(stopSignalPath)).toBe(false);
    } finally {
      clearTimeout(consumerTimer);
    }
  });
});
