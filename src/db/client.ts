import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type SqliteDatabase = Database.Database;

/**
 * Opens a SQLite database with production-safe defaults:
 * - WAL mode: allows concurrent readers while writing (critical for HTTP server + CLI access)
 * - busy_timeout: waits up to 5s on lock contention instead of failing immediately
 * - foreign_keys: enforces relational integrity (e.g. cascading deletes on sessions)
 */
export function openDatabase(databasePath: string): SqliteDatabase {
  if (databasePath !== ':memory:') {
    const dir = path.dirname(databasePath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(databasePath);

  if (databasePath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  return db;
}
