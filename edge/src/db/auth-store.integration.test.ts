import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg, { type Pool } from 'pg';
import { createLogger } from '../log.js';
import { migrate } from './migrate.js';
import { AuthConflictError, createAuthStore } from './auth-store.js';

const url = process.env.DATABASE_URL_TEST;
describe.skipIf(!url)('auth store (integration)', () => {
  let admin: Pool;
  let pool: Pool;
  const schema = `gh_auth_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    await migrate(pool, { log: createLogger('test', 'silent') });
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.end();
  });
  it('serializes concurrent removal of last active admins', async () => {
    const store = createAuthStore(pool);
    const first = await store.bootstrapAdmin('first', 'hash');
    const second = await store.createUser('second', 'admin', 'hash');
    const results = await Promise.allSettled([
      store.updateUser(first.id, { disabled: true }), store.updateUser(second.id, { role: 'viewer' }),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected' && r.reason instanceof AuthConflictError)).toHaveLength(1);
    expect((await store.listUsers()).filter(u => u.role === 'admin' && !u.disabled)).toHaveLength(1);
    await expect(store.bootstrapAdmin('third', 'hash')).rejects.toBeInstanceOf(AuthConflictError);
  });
  it('revokes sessions on account changes and rejects stale credentials', async () => {
    const store = createAuthStore(pool);
    const user = await store.createUser('viewer', 'viewer', 'old');
    expect(user.must_change_password).toBe(true);
    expect(await store.createSession(user.id, 'old', 'token', Date.now() + 60000)).toBe(true);
    expect((await store.getSession('token'))?.user.id).toBe(user.id);
    expect(await store.changePassword(user.id, 'old', 'new')).toBe(true);
    expect(await store.getSession('token')).toBeNull();
    expect(await store.createSession(user.id, 'old', 'stale', Date.now() + 60000)).toBe(false);
    expect(await store.createSession(user.id, 'new', 'fresh', Date.now() + 60000)).toBe(true);
    await store.updateUser(user.id, { role: 'operator' });
    expect(await store.getSession('fresh')).toBeNull();
    expect((await store.resetPassword(user.id, 'reset'))?.must_change_password).toBe(true);
    expect((await store.findCredentials('viewer'))?.passwordHash).toBe('reset');
    expect(await store.createSession(user.id, 'reset', 'expired', Date.now() - 1000)).toBe(true);
    expect(await store.getSession('expired')).toBeNull();
    await store.purgeExpiredSessions();
    expect((await pool.query("SELECT 1 FROM auth_sessions WHERE token_hash = 'expired'")).rowCount).toBe(0);
  });
});
