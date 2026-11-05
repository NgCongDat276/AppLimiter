import Database, { type Database as DatabaseInstance } from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS apps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  process_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  limit_seconds INTEGER NOT NULL CHECK (limit_seconds > 0),
  lock_seconds INTEGER NOT NULL CHECK (lock_seconds > 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS app_usage (
  app_id INTEGER PRIMARY KEY,
  usage_date TEXT NOT NULL,
  used_seconds REAL NOT NULL DEFAULT 0 CHECK (used_seconds >= 0),
  locked_until_ms INTEGER,
  updated_at_ms INTEGER NOT NULL,
  FOREIGN KEY (app_id) REFERENCES apps(id) ON DELETE CASCADE
);
`;

let defaultDbInstance: DatabaseInstance | null = null;

export function getDefaultDatabasePath(): string {
  if (process.env.APP_LIMITER_DB_PATH) {
    return process.env.APP_LIMITER_DB_PATH;
  }

  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appDataDir = path.join(localAppData, 'AppLimiter');
  return path.join(appDataDir, 'app-limiter.db');
}

export function initDatabase(dbPath?: string): DatabaseInstance {
  const resolvedPath = dbPath ?? getDefaultDatabasePath();

  // If in-memory database (:memory:)
  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(resolvedPath);

  // Configure SQLite for high performance and concurrent readers
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  // Initialize schema
  db.exec(SCHEMA_SQL);

  // Migrate legacy UTC created_at timestamps to local time
  try {
    const userVersion = db.pragma('user_version', { simple: true }) as number;
    if (userVersion < 1) {
      db.exec(`
        UPDATE apps SET created_at = datetime(created_at, 'localtime') WHERE created_at IS NOT NULL;
        PRAGMA user_version = 1;
      `);
    }
  } catch {
    // Migration error should not prevent app start
  }

  return db;
}

export function getDatabase(dbPath?: string): DatabaseInstance {
  if (dbPath && dbPath !== getDefaultDatabasePath()) {
    return initDatabase(dbPath);
  }

  if (!defaultDbInstance) {
    defaultDbInstance = initDatabase();
  }

  return defaultDbInstance;
}

export function closeDatabase(): void {
  if (defaultDbInstance && defaultDbInstance.open) {
    defaultDbInstance.close();
    defaultDbInstance = null;
  }
}
