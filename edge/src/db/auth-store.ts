import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

export type Role = 'viewer' | 'operator' | 'admin';
export type User = { id: string; username: string; role: Role; disabled: boolean; must_change_password: boolean };
export type Session = { user: User; expiresAt: number };
export class AuthConflictError extends Error {
  constructor(message = 'Authentication account conflict') { super(message); this.name = 'AuthConflictError'; }
}
export interface AuthStore {
  findCredentials(username: string): Promise<{ user: User; passwordHash: string } | null>;
  createSession(userId: string, passwordHash: string, tokenHash: string, expiresAt: number): Promise<boolean>;
  getSession(tokenHash: string): Promise<Session | null>;
  revokeSession(tokenHash: string): Promise<void>;
  listUsers(): Promise<User[]>;
  createUser(username: string, role: Role, passwordHash: string): Promise<User>;
  updateUser(id: string, patch: { role?: Role; disabled?: boolean }): Promise<User | null>;
  resetPassword(id: string, passwordHash: string): Promise<User | null>;
  changePassword(id: string, oldHash: string, newHash: string): Promise<boolean>;
  bootstrapAdmin(username: string, passwordHash: string): Promise<User>;
  purgeExpiredSessions(): Promise<void>;
}
const fields = 'id, username, role, disabled, must_change_password';
function conflict(err: unknown): never {
  if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') throw new AuthConflictError();
  throw err;
}
export function createAuthStore(pool: Pool): AuthStore {
  async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
    catch (err) { await client.query('ROLLBACK'); throw err; }
    finally { client.release(); }
  }
  async function adminLock(client: PoolClient) { await client.query("SELECT pg_advisory_xact_lock(hashtext('greenhouse.auth.admin'))"); }
  async function revoke(client: PoolClient, id: string) { await client.query('DELETE FROM auth_sessions WHERE user_id = $1', [id]); }
  return {
    async findCredentials(username) {
      const row = (await pool.query<User & { password_hash: string }>(`SELECT ${fields}, password_hash FROM auth_users WHERE username = $1`, [username])).rows[0];
      if (!row) return null;
      const { password_hash, ...user } = row;
      return { user, passwordHash: password_hash };
    },
    async createSession(userId, passwordHash, tokenHash, expiresAt) {
      return transaction(async client => {
        const row = await client.query('SELECT id FROM auth_users WHERE id = $1 AND password_hash = $2 AND NOT disabled FOR UPDATE', [userId, passwordHash]);
        if (!row.rowCount) return false;
        await client.query('INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)', [userId, tokenHash, new Date(expiresAt)]);
        return true;
      });
    },
    async getSession(tokenHash) {
      const row = (await pool.query<User & { expires_at: Date }>(`SELECT u.id, u.username, u.role, u.disabled, u.must_change_password, s.expires_at FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled`, [tokenHash])).rows[0];
      if (!row) return null;
      const { expires_at, ...user } = row;
      return { user, expiresAt: expires_at.getTime() };
    },
    async revokeSession(tokenHash) { await pool.query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenHash]); },
    async listUsers() { return (await pool.query<User>(`SELECT ${fields} FROM auth_users ORDER BY username`)).rows; },
    async createUser(username, role, passwordHash) {
      try { return (await pool.query<User>(`INSERT INTO auth_users (id, username, role, password_hash) VALUES ($1, $2, $3, $4) RETURNING ${fields}`, [randomUUID(), username, role, passwordHash])).rows[0]!; }
      catch (err) { return conflict(err); }
    },
    async updateUser(id, patch) {
      return transaction(async client => {
        await adminLock(client);
        const user = (await client.query<User>(`SELECT ${fields} FROM auth_users WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!user) return null;
        const role = patch.role ?? user.role, disabled = patch.disabled ?? user.disabled;
        if (user.role === 'admin' && !user.disabled && (role !== 'admin' || disabled)) {
          const count = await client.query<{ count: string }>("SELECT count(*) AS count FROM auth_users WHERE role = 'admin' AND NOT disabled");
          if (Number(count.rows[0]!.count) <= 1) throw new AuthConflictError('Cannot remove last active administrator');
        }
        const updated = (await client.query<User>(`UPDATE auth_users SET role = $2, disabled = $3 WHERE id = $1 RETURNING ${fields}`, [id, role, disabled])).rows[0];
        if (role !== user.role || disabled !== user.disabled) await revoke(client, id);
        return updated!;
      });
    },
    async resetPassword(id, passwordHash) {
      return transaction(async client => {
        const row = (await client.query<User>(`UPDATE auth_users SET password_hash = $2, must_change_password = true WHERE id = $1 RETURNING ${fields}`, [id, passwordHash])).rows[0];
        if (!row) return null;
        await revoke(client, id); return row;
      });
    },
    async changePassword(id, oldHash, newHash) {
      return transaction(async client => {
        const row = await client.query('UPDATE auth_users SET password_hash = $3, must_change_password = false WHERE id = $1 AND password_hash = $2 AND NOT disabled RETURNING id', [id, oldHash, newHash]);
        if (!row.rowCount) return false;
        await revoke(client, id); return true;
      });
    },
    async bootstrapAdmin(username, passwordHash) {
      try { return await transaction(async client => {
        await adminLock(client);
        const existing = await client.query("SELECT 1 FROM auth_users WHERE role = 'admin' AND NOT disabled LIMIT 1");
        if (existing.rowCount) throw new AuthConflictError('Active administrator already exists');
        return (await client.query<User>(`INSERT INTO auth_users (id, username, role, password_hash, must_change_password) VALUES ($1, $2, 'admin', $3, false) RETURNING ${fields}`, [randomUUID(), username, passwordHash])).rows[0]!;
      }); } catch (err) { return conflict(err); }
    },
    async purgeExpiredSessions() { await pool.query('DELETE FROM auth_sessions WHERE expires_at <= now()'); },
  };
}
