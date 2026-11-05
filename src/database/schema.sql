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
