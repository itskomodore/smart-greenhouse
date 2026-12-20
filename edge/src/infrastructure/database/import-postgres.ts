import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import pg, { type Client } from 'pg';
import { loadDbConfig, loadDotEnv } from '../../config/index.js';
import { migrateSqlite, openSqlite, restoreLegacyHistory } from './sqlite.js';

const CORE_TABLES = ['readings', 'irrigation_events', 'commands', 'settings', 'alarms', 'outbox'] as const;
const OPTIONAL_TABLES = ['weather_forecasts', 'weather_decisions', 'auth_users'] as const;
const JSON_COLUMNS = new Set(['settings.value', 'outbox.payload', 'weather_forecasts.rain_samples']);
const BATCH_SIZE = 1000;

class ImportError extends Error {}

function identifier(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}

function sqliteValue(value: unknown): SQLInputValue {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === null || typeof value === 'number' || typeof value === 'string') return value;
  throw new ImportError('Source row contains an unsupported value');
}

function safeCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' &&
      /^[A-Z0-9_]{1,40}$/.test(err.code)) return ` (${err.code})`;
  return '';
}

async function copyTable(client: Client, db: DatabaseSync, table: string, optional: boolean): Promise<number> {
  const source = await client.query<{ present: boolean }>('SELECT to_regclass($1) IS NOT NULL AS present', [table]);
  if (!source.rows[0]?.present) {
    if (optional) return 0;
    throw new ImportError(`Source does not contain the required ${table} table`);
  }

  const columns = db.prepare(`PRAGMA table_info(${identifier(table)})`).all().map(({ name }) => String(name))
    // These normalized foreign keys do not exist in the legacy PostgreSQL schema.
    .filter(name => table !== 'commands' || (name !== 'actuator_id' && name !== 'session_id'));
  const names = columns.map(identifier).join(', ');
  const select = columns.map((column) => {
    const name = identifier(column);
    return JSON_COLUMNS.has(`${table}.${column}`) ? `${name}::text AS ${name}` : name;
  }).join(', ');
  const insert = db.prepare(
    `INSERT INTO ${identifier(table)} (${names}) VALUES (${columns.map(() => '?').join(', ')})`,
  );

  await client.query(`DECLARE greenhouse_import NO SCROLL CURSOR FOR SELECT ${select} FROM ${identifier(table)}`);
  let copied = 0;
  while (true) {
    const { rows } = await client.query(`FETCH FORWARD ${BATCH_SIZE} FROM greenhouse_import`);
    for (const row of rows) insert.run(...columns.map((column) => sqliteValue(row[column])));
    copied += rows.length;
    if (rows.length < BATCH_SIZE) break;
  }
  await client.query('CLOSE greenhouse_import');
  return copied;
}

/** Copy a read-only snapshot into a new local file. Sessions are omitted to require a fresh login. */
export async function importPostgres(connectionString: string, targetPath: string): Promise<Record<string, number>> {
  if (targetPath === ':memory:') throw new ImportError('Import requires a SQLite file path');
  const destination = resolve(targetPath);
  if (existsSync(destination)) throw new ImportError('SQLite destination already exists. Choose an unused DB_PATH.');
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(parent, '.greenhouse-import-'));
  const temporary = join(stage, 'database.sqlite');
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5_000, query_timeout: 30_000 });
  let db: DatabaseSync | undefined;
  let step = 'opening PostgreSQL';
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    step = 'creating the temporary SQLite database';
    db = openSqlite(temporary);
    migrateSqlite(db);
    db.exec('BEGIN IMMEDIATE');
    const counts: Record<string, number> = {};
    for (const table of CORE_TABLES) {
      step = `copying ${table}`;
      counts[table] = await copyTable(client, db, table, false);
    }
    for (const table of OPTIONAL_TABLES) {
      step = `copying ${table}`;
      counts[table] = await copyTable(client, db, table, true);
    }

    restoreLegacyHistory(db);
    step = 'checking the SQLite database';
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get() !== undefined) {
      throw new ImportError('SQLite validation failed. No destination was published.');
    }
    db.exec('COMMIT');
    await client.query('COMMIT');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    db = undefined;
    step = 'publishing the SQLite database';
    linkSync(temporary, destination);
    return counts;
  } catch (err) {
    if (err instanceof ImportError) throw err;
    if (safeCode(err) === ' (EEXIST)') {
      throw new ImportError('SQLite destination already exists. Choose an unused DB_PATH.');
    }
    throw new ImportError(`PostgreSQL import failed while ${step}${safeCode(err)}. No destination was published.`);
  } finally {
    try {
      db?.close();
    } finally {
      await client.end().catch(() => undefined);
      rmSync(stage, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    loadDotEnv();
    const source = process.env.DATABASE_URL;
    if (!source) throw new ImportError('Set DATABASE_URL to the existing PostgreSQL database before importing.');
    const { DB_PATH } = loadDbConfig();
    const counts = await importPostgres(source, DB_PATH);
    process.stdout.write('PostgreSQL import complete. Copied rows:\n');
    for (const [table, count] of Object.entries(counts)) process.stdout.write(`  ${table}: ${count}\n`);
  } catch (err) {
    const message = err instanceof ImportError ? err.message : 'PostgreSQL import failed while preparing configuration.';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
