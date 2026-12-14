import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sqliteTransaction } from './sqlite.js';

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
type UserRow = { id: string; username: string; role: Role; disabled: number; must_change_password: number };
function user(row: UserRow): User {
  return { ...row, disabled: Boolean(row.disabled), must_change_password: Boolean(row.must_change_password) };
}
function conflict(err: unknown): never {
  if (err instanceof Error && /UNIQUE constraint failed/.test(err.message)) throw new AuthConflictError();
  throw err;
}
export function createAuthStore(db: DatabaseSync): AuthStore {
  const revoke = (id: string) => db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(id);
  return {
    async findCredentials(username) {
      const row = db.prepare(`SELECT ${fields}, password_hash FROM auth_users WHERE username = ?`).get(username) as (UserRow & { password_hash: string }) | undefined;
      if (!row) return null;
      const { password_hash, ...account } = row;
      return { user: user(account), passwordHash: password_hash };
    },
    async createSession(userId, passwordHash, tokenHash, expiresAt) {
      return sqliteTransaction(db, () => {
        if (!db.prepare('SELECT id FROM auth_users WHERE id = ? AND password_hash = ? AND disabled = 0').get(userId, passwordHash)) return false;
        db.prepare('INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(userId, tokenHash, new Date(expiresAt).toISOString());
        return true;
      });
    },
    async getSession(tokenHash) {
      const row = db.prepare(`SELECT u.id, u.username, u.role, u.disabled, u.must_change_password, s.expires_at FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`).get(tokenHash, new Date().toISOString()) as (UserRow & { expires_at: string }) | undefined;
      if (!row) return null;
      const { expires_at, ...account } = row;
      return { user: user(account), expiresAt: Date.parse(expires_at) };
    },
    async revokeSession(tokenHash) { db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash); },
    async listUsers() { return (db.prepare(`SELECT ${fields} FROM auth_users ORDER BY username`).all() as UserRow[]).map(user); },
    async createUser(username, role, passwordHash) {
      try { return user(db.prepare(`INSERT INTO auth_users (id, username, role, password_hash) VALUES (?, ?, ?, ?) RETURNING ${fields}`).get(randomUUID(), username, role, passwordHash) as UserRow); }
      catch (err) { return conflict(err); }
    },
    async updateUser(id, patch) {
      return sqliteTransaction(db, () => {
        const row = db.prepare(`SELECT ${fields} FROM auth_users WHERE id = ?`).get(id) as UserRow | undefined;
        if (!row) return null;
        const current = user(row), role = patch.role ?? current.role, disabled = patch.disabled ?? current.disabled;
        if (current.role === 'admin' && !current.disabled && (role !== 'admin' || disabled)) {
          const count = db.prepare("SELECT count(*) AS count FROM auth_users WHERE role = 'admin' AND disabled = 0").get() as { count: number };
          if (count.count <= 1) throw new AuthConflictError('Cannot remove last active administrator');
        }
        const updated = db.prepare(`UPDATE auth_users SET role = ?, disabled = ? WHERE id = ? RETURNING ${fields}`).get(role, Number(disabled), id) as UserRow;
        if (role !== current.role || disabled !== current.disabled) revoke(id);
        return user(updated);
      });
    },
    async resetPassword(id, passwordHash) {
      return sqliteTransaction(db, () => {
        const row = db.prepare(`UPDATE auth_users SET password_hash = ?, must_change_password = 1 WHERE id = ? RETURNING ${fields}`).get(passwordHash, id) as UserRow | undefined;
        if (!row) return null;
        revoke(id); return user(row);
      });
    },
    async changePassword(id, oldHash, newHash) {
      return sqliteTransaction(db, () => {
        const row = db.prepare('UPDATE auth_users SET password_hash = ?, must_change_password = 0 WHERE id = ? AND password_hash = ? AND disabled = 0 RETURNING id').get(newHash, id, oldHash);
        if (!row) return false;
        revoke(id); return true;
      });
    },
    async bootstrapAdmin(username, passwordHash) {
      try { return sqliteTransaction(db, () => {
        if (db.prepare("SELECT 1 FROM auth_users WHERE role = 'admin' AND disabled = 0 LIMIT 1").get()) throw new AuthConflictError('Active administrator already exists');
        return user(db.prepare(`INSERT INTO auth_users (id, username, role, password_hash, must_change_password) VALUES (?, ?, 'admin', ?, 0) RETURNING ${fields}`).get(randomUUID(), username, passwordHash) as UserRow);
      }); } catch (err) { return conflict(err); }
    },
    async purgeExpiredSessions() { db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(new Date().toISOString()); },
  };
}
