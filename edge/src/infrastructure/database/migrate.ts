import { loadDbConfig, loadDotEnv } from '../../config/index.js';
import { createLogger } from '../logger.js';
import { migrateSqlite, openSqlite } from './sqlite.js';

const log = createLogger('db.migrate');
try {
  loadDotEnv();
  const { DB_PATH } = loadDbConfig();
  const db = openSqlite(DB_PATH);
  try {
    const applied = migrateSqlite(db);
    log.info({ applied: applied.length }, 'SQLite schema ready');
  } finally {
    db.close();
  }
} catch (err) {
  log.error({ err }, 'SQLite migration failed');
  process.exitCode = 1;
}
