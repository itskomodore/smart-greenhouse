import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openSqlite, migrateSqlite } from '../../../src/infrastructure/database/sqlite.js';
import { AuthConflictError, createAuthStore } from '../../../src/modules/accounts/repositories/account.repository.js';

describe('auth store (integration)', () => {
  let db: DatabaseSync;
  let other: DatabaseSync;
  const dir = mkdtempSync(join(tmpdir(), 'greenhouse-auth-'));
  beforeAll(() => { db = openSqlite(join(dir, 'auth.sqlite')); migrateSqlite(db); other = openSqlite(join(dir, 'auth.sqlite')); });
  afterAll(() => { other.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  it('serializes concurrent removal of last active admins', async () => {
    const store = createAuthStore(db);
    const first = await store.bootstrapAdmin('first', 'hash');
    const second = await store.createUser('second', 'admin', 'hash');
    const results = await Promise.allSettled([
      store.updateUser(first.id, { disabled: true }), createAuthStore(other).updateUser(second.id, { role: 'viewer' }),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected' && r.reason instanceof AuthConflictError)).toHaveLength(1);
    expect((await store.listUsers()).filter(u => u.role === 'admin' && !u.disabled)).toHaveLength(1);
    await expect(store.bootstrapAdmin('third', 'hash')).rejects.toBeInstanceOf(AuthConflictError);
  });
  it('fails closed when another connection holds the write lock', async () => {
    const store = createAuthStore(other);
    db.exec('BEGIN IMMEDIATE');
    try {
      await expect(store.bootstrapAdmin('locked', 'hash')).rejects.toThrow();
    } finally {
      db.exec('ROLLBACK');
    }
    expect(await store.findCredentials('locked')).toBeNull();
  });
  it('revokes sessions on account changes and rejects stale credentials', async () => {
    const store = createAuthStore(db);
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
    expect(db.prepare("SELECT 1 FROM auth_sessions WHERE token_hash = 'expired'").get()).toBeUndefined();
  });
});
