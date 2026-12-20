import { DEFAULT_OFFLINE_THRESHOLD_MIN } from './env.js';

export const SESSION_SECRET_KEY = 'session_secret';

export type UserRole = 'admin' | 'user';

export interface UserRecord {
  id: string;
  username: string;
  password_hash: string;
  role: UserRole;
  disabled: number;
  telegram_enabled: number;
  telegram_bot_token: string;
  telegram_chat_id: string;
  offline_threshold_min: number;
  created_at: string;
}

export interface AlertConfigPatch {
  telegram_enabled?: boolean;
  telegram_bot_token?: string;
  telegram_chat_id?: string;
  offline_threshold_min?: number;
}

export async function getSessionSecret(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare('SELECT value FROM app_config WHERE key = ?')
    .bind(SESSION_SECRET_KEY)
    .first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSessionSecret(db: D1Database, secret: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_config (key, value, updated_at)
       VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(SESSION_SECRET_KEY, secret)
    .run();
}

export async function countUsers(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>();
  return Number(row?.count ?? 0);
}

export async function getUserById(db: D1Database, userId: string): Promise<UserRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, username, password_hash, role, disabled,
              telegram_enabled, telegram_bot_token, telegram_chat_id,
              offline_threshold_min, created_at
       FROM users WHERE id = ?`,
    )
    .bind(userId)
    .first<UserRecord>();
  return row ?? null;
}

export async function getUserByUsername(db: D1Database, username: string): Promise<UserRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, username, password_hash, role, disabled,
              telegram_enabled, telegram_bot_token, telegram_chat_id,
              offline_threshold_min, created_at
       FROM users WHERE username = ?`,
    )
    .bind(username)
    .first<UserRecord>();
  return row ?? null;
}

export function normalizeOfflineThreshold(value: number): number {
  return Number.isFinite(value) && value >= 1 && value <= 1440
    ? Math.floor(value)
    : DEFAULT_OFFLINE_THRESHOLD_MIN;
}

export async function saveUserAlertConfig(
  db: D1Database,
  userId: string,
  patch: AlertConfigPatch,
): Promise<UserRecord | null> {
  if (patch.telegram_enabled !== undefined) {
    await db
      .prepare('UPDATE users SET telegram_enabled = ? WHERE id = ?')
      .bind(patch.telegram_enabled ? 1 : 0, userId)
      .run();
  }
  if (patch.telegram_chat_id !== undefined) {
    await db
      .prepare('UPDATE users SET telegram_chat_id = ? WHERE id = ?')
      .bind(patch.telegram_chat_id.trim(), userId)
      .run();
  }
  if (patch.telegram_bot_token !== undefined) {
    await db
      .prepare('UPDATE users SET telegram_bot_token = ? WHERE id = ?')
      .bind(patch.telegram_bot_token.trim(), userId)
      .run();
  }
  if (patch.offline_threshold_min !== undefined) {
    await db
      .prepare('UPDATE users SET offline_threshold_min = ? WHERE id = ?')
      .bind(normalizeOfflineThreshold(patch.offline_threshold_min), userId)
      .run();
  }
  return getUserById(db, userId);
}
