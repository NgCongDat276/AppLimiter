import { describe, it, expect, vi } from 'vitest';
import { ProcessService } from '../src/services/process.service.js';

describe('ProcessService', () => {
  it('groups multiple PIDs for the same application name and normalizes names', async () => {
    const mockProcesses = [
      { pid: 101, name: 'Chrome.exe' },
      { pid: 102, name: 'chrome.EXE' },
      { pid: 103, name: 'CHROME.exe' },
      { pid: 201, name: 'Discord.exe' },
      { pid: 301, name: 'notepad' }, // without .exe
    ];

    const service = new ProcessService({
      psListFn: async () => mockProcesses,
      killPidFn: async () => {},
    });

    const snapshot = await service.getSnapshot();

    expect(snapshot.runningNames.has('chrome.exe')).toBe(true);
    expect(snapshot.runningNames.has('discord.exe')).toBe(true);
    expect(snapshot.runningNames.has('notepad.exe')).toBe(true);
    expect(snapshot.runningNames.has('slack.exe')).toBe(false);

    // Chrome has 3 PIDs grouped together
    const chromePids = snapshot.pidsByName.get('chrome.exe');
    expect(chromePids).toEqual([101, 102, 103]);

    // Discord has 1 PID
    const discordPids = snapshot.pidsByName.get('discord.exe');
    expect(discordPids).toEqual([201]);
  });

  it('checks isRunning case-insensitively with and without .exe extension', async () => {
    const mockProcesses = [
      { pid: 501, name: 'Notepad.exe' },
    ];

    const service = new ProcessService({
      psListFn: async () => mockProcesses,
    });

    const snapshot = await service.getSnapshot();

    expect(await service.isRunning('notepad.exe', snapshot)).toBe(true);
    expect(await service.isRunning('NOTEPAD', snapshot)).toBe(true);
    expect(await service.isRunning('notepad', snapshot)).toBe(true);
    expect(await service.isRunning('calc.exe', snapshot)).toBe(false);
  });

  it('closes all PIDs belonging to the target process', async () => {
    const killedPids: number[] = [];
    const mockProcesses = [
      { pid: 1001, name: 'chrome.exe' },
      { pid: 1002, name: 'chrome.exe' },
      { pid: 2001, name: 'code.exe' },
    ];

    const service = new ProcessService({
      psListFn: async () => mockProcesses,
      killPidFn: async (pid) => {
        killedPids.push(pid);
      },
    });

    const result = await service.closeProcess('Chrome.exe');

    expect(result.success).toBe(true);
    expect(result.closedCount).toBe(2);
    expect(killedPids).toEqual([1001, 1002]);
  });

  it('handles closing a non-running process gracefully', async () => {
    const service = new ProcessService({
      psListFn: async () => [{ pid: 101, name: 'explorer.exe' }],
      killPidFn: async () => {},
    });

    const result = await service.closeProcess('nonexistent.exe');
    expect(result.success).toBe(true);
    expect(result.closedCount).toBe(0);
  });

  it('captures errors without throwing unhandled exceptions', async () => {
    const service = new ProcessService({
      psListFn: async () => [{ pid: 999, name: 'protected.exe' }],
      killPidFn: async () => {
        throw new Error('Access is denied');
      },
    });

    const result = await service.closeProcess('protected.exe');
    expect(result.success).toBe(false);
    expect(result.closedCount).toBe(0);
    expect(result.error).toContain('Access is denied');
  });

  it('can take a real snapshot of OS processes', async () => {
    const service = new ProcessService();
    const snapshot = await service.getSnapshot();

    expect(snapshot.runningNames.size).toBeGreaterThan(0);
    expect(snapshot.timestampMs).toBeGreaterThan(0);

    // Current test process is running node.exe
    expect(snapshot.runningNames.has('node.exe')).toBe(true);
  });

  describe('graceful close before force-kill', () => {
    it('closes gracefully without force-killing when processes exit within grace period', async () => {
      const gracefulPids: number[] = [];
      const forcedPids: number[] = [];
      let processes = [
        { pid: 3001, name: 'notepad.exe' },
        { pid: 3002, name: 'notepad.exe' },
      ];

      const service = new ProcessService({
        psListFn: async () => processes,
        gracefulKillPidFn: async (pid) => {
          gracefulPids.push(pid);
          // Process exits cleanly after graceful request
          processes = processes.filter((p) => p.pid !== pid);
        },
        killPidFn: async (pid) => {
          forcedPids.push(pid);
        },
        gracefulTimeoutMs: 2000,
        gracefulPollIntervalMs: 500,
        sleepFn: async () => {},
      });

      const result = await service.closeProcess('notepad.exe');

      expect(result.success).toBe(true);
      expect(result.closedCount).toBe(2);
      expect(result.gracefulClosedCount).toBe(2);
      expect(result.forcedClosedCount).toBe(0);
      expect(gracefulPids).toEqual([3001, 3002]);
      expect(forcedPids).toEqual([]);
    });

    it('falls back to force-kill only for processes that survive the grace period', async () => {
      const gracefulPids: number[] = [];
      const forcedPids: number[] = [];
      let processes = [
        { pid: 4001, name: 'chrome.exe' }, // exits gracefully
        { pid: 4002, name: 'chrome.exe' }, // refuses graceful close, requires /F
      ];

      const service = new ProcessService({
        psListFn: async () => processes,
        gracefulKillPidFn: async (pid) => {
          gracefulPids.push(pid);
          if (pid === 4001) {
            processes = processes.filter((p) => p.pid !== 4001);
          }
        },
        killPidFn: async (pid) => {
          forcedPids.push(pid);
          processes = processes.filter((p) => p.pid !== pid);
        },
        gracefulTimeoutMs: 1500,
        gracefulPollIntervalMs: 500,
        sleepFn: async () => {},
      });

      const result = await service.closeProcess('chrome.exe');

      expect(result.success).toBe(true);
      expect(result.closedCount).toBe(2);
      expect(result.gracefulClosedCount).toBe(1);
      expect(result.forcedClosedCount).toBe(1);
      expect(gracefulPids).toEqual([4001, 4002]);
      expect(forcedPids).toEqual([4002]);
    });
  });
});
