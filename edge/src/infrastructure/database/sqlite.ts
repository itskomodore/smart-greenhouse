import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';

// Older Vite test runners do not recognize flagged Node built-ins as external modules.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export function openSqlite(path: string): DatabaseSyncType {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 0; PRAGMA journal_mode = WAL;');
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

export function sqliteTransaction<T>(db: DatabaseSyncType, callback: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* preserve original error */ }
    throw err;
  }
}

function migrationDirectory(): string {
  const local = join(dirname(fileURLToPath(import.meta.url)), 'sqlite-migrations');
  const source = fileURLToPath(new URL('../../../src/infrastructure/database/sqlite-migrations', import.meta.url));
  return existsSync(local) ? local : source;
}

/** The PostgreSQL importer copies old tables after creating the current schema. */
export function restoreLegacyHistory(db: DatabaseSyncType): void {
  db.exec(readFileSync(join(migrationDirectory(), '005_legacy_history.sql'), 'utf8'));
}

export function migrateSqlite(db: DatabaseSyncType): string[] {
  const dir = migrationDirectory();
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    sqliteTransaction(db, () => {
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(name)) return;
      db.exec(readFileSync(join(dir, name), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(name);
      applied.push(name);
    });
  }
  return applied;
}
