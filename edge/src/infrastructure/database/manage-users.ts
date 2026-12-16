import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { loadDbConfig, loadDotEnv } from '../../config/index.js';
import { hashPassword } from '../../modules/accounts/services/password.service.js';
import { createLogger } from '../logger.js';
import { createAuthStore } from '../../modules/accounts/repositories/account.repository.js';
import { migrateSqlite, openSqlite } from './sqlite.js';

async function prompt(label: string, secret = false): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('An interactive terminal is required');
  const output = secret ? new Writable({ write(_chunk, _encoding, callback) { callback(); } }) : process.stderr;
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const abort = new AbortController();
  rl.once('SIGINT', () => abort.abort());
  try {
    process.stderr.write(label);
    return await rl.question('', { signal: abort.signal });
  } finally {
    rl.close();
    if (secret) process.stderr.write('\n');
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if ((command !== 'bootstrap' && command !== 'reset') || process.argv.length !== 3) {
    throw new Error('Usage: manage-users.js bootstrap|reset (credentials are prompted interactively)');
  }
  loadDotEnv();
  const cfg = loadDbConfig();
  const username = (await prompt('Username: ')).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username)) throw new Error('Invalid username');
  const password = await prompt('Password: ', true);
  const confirmation = await prompt('Confirm password: ', true);
  if (password.length < 5 || password.length > 128) throw new Error('Password must be 5–128 characters');
  if (password !== confirmation) throw new Error('Passwords do not match');

  const db = openSqlite(cfg.DB_PATH);
  try {
    const applied = migrateSqlite(db);
    if (applied.length > 0) createLogger('db.manage-users').info({ applied: applied.length }, 'SQLite schema ready');
    const store = createAuthStore(db);
    const passwordHash = await hashPassword(password);
    if (command === 'bootstrap') {
      await store.bootstrapAdmin(username, passwordHash);
      process.stdout.write('Administrator created.\n');
    } else {
      const user = await store.findCredentials(username);
      if (!user) throw new Error('User not found');
      if (!await store.resetPassword(user.user.id, passwordHash)) throw new Error('User not found');
      process.stdout.write('Password reset; user must change it at next sign-in.\n');
    }
  } finally {
    db.close();
  }
}

try {
  await main();
} catch (err) {
  process.stderr.write(`User management failed: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
