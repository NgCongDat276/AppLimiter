export interface AppConfig {
  id: number;
  processName: string;
  limitSeconds: number;
  lockSeconds: number;
  enabled: boolean;
  createdAt: string;
}

export interface AppUsage {
  appId: number;
  usageDate: string; // YYYY-MM-DD in local time
  usedSeconds: number;
  lockedUntilMs: number | null; // Epoch ms timestamp
  updatedAtMs: number;
}

export type AppStatus = 'AVAILABLE' | 'RUNNING' | 'LOCKED';

export interface AppStatusInfo {
  config: AppConfig;
  usage: AppUsage | null;
  status: AppStatus;
  remainingUsageSeconds: number;
  remainingLockSeconds: number;
}

export interface Clock {
  nowMs(): number;
  localDate(ms?: number): string; // 'YYYY-MM-DD'
  nowDate(): Date;
}

export interface ProcessSnapshot {
  runningNames: Set<string>;
  pidsByName: Map<string, number[]>;
  timestampMs: number;
}

export interface ProcessAdapter {
  getSnapshot(): Promise<ProcessSnapshot>;
  isRunning(processName: string, snapshot?: ProcessSnapshot): Promise<boolean>;
  closeProcess(processName: string): Promise<{ success: boolean; closedCount: number; error?: string }>;
}
