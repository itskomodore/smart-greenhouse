import { z } from 'zod';
import {
  clearSessionCookie,
  createSessionCookie,
  generateRandomToken,
  hashPassword,
  sha256Hex,
  verifyPasswordHash,
  verifySessionCookie,
} from './auth.js';
import {
  countUsers,
  getSessionSecret,
  getUserById,
  getUserByUsername,
  saveUserAlertConfig,
  setSessionSecret,
  type UserRecord,
} from './config.js';
import type { Env } from './env.js';
import { sendTelegramAlert } from './telegram.js';

const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/);

const setupSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(200),
});

const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(1).max(64),
  password: z.string().min(1).max(200),
});

const createUserSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(200),
  role: z.enum(['admin', 'user']).default('user'),
});

const updateUserSchema = z.object({
  disabled: z.boolean().optional(),
  password: z.string().min(8).max(200).optional(),
});

const passwordChangeSchema = z.object({
  current_password: z.string().min(1).max(200),
  new_password: z.string().min(8).max(200),
});

const settingsPatchSchema = z.object({
  telegram_enabled: z.boolean().optional(),
  telegram_bot_token: z.string().max(300).optional(),
  telegram_chat_id: z.string().max(100).optional(),
  offline_threshold_min: z.number().int().min(1).max(1440).optional(),
});

const provisionEdgeSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  name: z.string().trim().min(1).max(100),
});

const RANGE_MS: Record<string, number> = {
  '24h': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
  '30d': 30 * 24 * 60 * 60_000,
};
const MAX_CHART_POINTS = 400;

function json(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers });
}

function publicUser(user: UserRecord) {
  return { id: user.id, username: user.username, role: user.role };
}

function redactSettings(user: UserRecord) {
  return {
    telegram_enabled: user.telegram_enabled === 1,
    telegram_chat_id: user.telegram_chat_id,
    telegram_bot_token_configured: user.telegram_bot_token.length > 0,
    offline_threshold_min: user.offline_threshold_min,
  };
}

function parseJsonOrNull(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isOnline(lastSeenAt: string | null, thresholdMin: number, nowMs: number): boolean {
  if (!lastSeenAt) return false;
  const parsed = Date.parse(lastSeenAt);
  return Number.isFinite(parsed) && nowMs - parsed <= thresholdMin * 60_000;
}

function downsample<T>(items: T[], maxPoints: number): T[] {
  if (items.length <= maxPoints) return items;
  const step = (items.length - 1) / (maxPoints - 1);
  const out: T[] = [];
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.round(i * step);
    const item = items[idx];
    if (item !== undefined) out.push(item);
  }
  return out;
}

async function resolveSessionUser(
  request: Request,
  db: D1Database,
  sessionSecret: string | null,
  nowMs: number,
): Promise<UserRecord | null> {
  const userId = await verifySessionCookie(request.headers.get('Cookie'), sessionSecret, nowMs);
  if (!userId) return null;
  const user = await getUserById(db, userId);
  if (!user || user.disabled === 1) return null;
  return user;
}

async function deleteEdgeData(db: D1Database, edgeId: string): Promise<void> {
  await db.prepare('DELETE FROM readings WHERE edge_id = ?').bind(edgeId).run();
  await db.prepare('DELETE FROM irrigation_events WHERE edge_id = ?').bind(edgeId).run();
  await db.prepare('DELETE FROM alarms WHERE edge_id = ?').bind(edgeId).run();
  await db.prepare('DELETE FROM edges WHERE id = ?').bind(edgeId).run();
}

export async function handleApi(request: Request, env: Env, nowMs = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const isHttps = url.protocol === 'https:';
  const [userCount, sessionSecret] = await Promise.all([
    countUsers(env.DB),
    getSessionSecret(env.DB),
  ]);
  const setupRequired = userCount === 0;

  if (path === '/api/auth/session' && method === 'GET') {
    if (setupRequired) return json({ setup_required: true, authenticated: false, user: null });
    const user = await resolveSessionUser(request, env.DB, sessionSecret, nowMs);
    return json({
      setup_required: false,
      authenticated: user !== null,
      user: user ? publicUser(user) : null,
    });
  }

  if (path === '/api/auth/setup' && method === 'POST') {
    if (!setupRequired) {
      return json({ error: 'already_configured', message: 'An admin account already exists' }, 409);
    }
    let body: unknown;
    try { body = await request.json(); } catch {
      return json({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
    }
    const parsed = setupSchema.safeParse(body);
    if (!parsed.success) {
      return json({
        error: 'invalid_request',
        message: 'Use a lowercase username (2-32 chars: a-z, 0-9, ., -, _) and password (min 8 chars)',
      }, 400);
    }
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(parsed.data.password);
    const nextSecret = sessionSecret ?? generateRandomToken(32);
    await setSessionSecret(env.DB, nextSecret);
    await env.DB
      .prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)')
      .bind(userId, parsed.data.username, passwordHash, 'admin')
      .run();
    const created = await getUserById(env.DB, userId);
    const cookie = await createSessionCookie(userId, nextSecret, isHttps, nowMs);
    return json({ authenticated: true, user: created ? publicUser(created) : null }, 200, { 'Set-Cookie': cookie });
  }

  if (path === '/api/auth/login' && method === 'POST') {
    if (setupRequired || !sessionSecret) {
      return json({ error: 'setup_required', message: 'Initial setup is required' }, 409);
    }
    let body: unknown;
    try { body = await request.json(); } catch {
      return json({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
    }
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: 'invalid_request', message: 'Username and password are required' }, 400);
    }
    const user = await getUserByUsername(env.DB, parsed.data.username);
    if (!user || user.disabled === 1) {
      return json({ error: 'unauthorized', message: 'Invalid username or password' }, 401);
    }
    const ok = await verifyPasswordHash(parsed.data.password, user.password_hash);
    if (!ok) return json({ error: 'unauthorized', message: 'Invalid username or password' }, 401);
    const cookie = await createSessionCookie(user.id, sessionSecret, isHttps, nowMs);
    return json({ authenticated: true, user: publicUser(user) }, 200, { 'Set-Cookie': cookie });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    return json({ authenticated: false }, 200, { 'Set-Cookie': clearSessionCookie(isHttps) });
  }

  const user = setupRequired ? null : await resolveSessionUser(request, env.DB, sessionSecret, nowMs);
  if (!user) return json({ error: 'unauthorized', message: 'Authentication required' }, 401);

  // ───── current user settings ─────

  if (path === '/api/settings' && method === 'GET') {
    return json(redactSettings(user));
  }

  if (path === '/api/settings' && method === 'PUT') {
    let body: unknown;
    try { body = await request.json(); } catch {
      return json({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
    }
    const parsed = settingsPatchSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: 'invalid_request', message: 'Invalid settings payload' }, 400);
    }
    const saved = await saveUserAlertConfig(env.DB, user.id, parsed.data);
    return json(redactSettings(saved ?? user));
  }

  if (path === '/api/settings/telegram-test' && method === 'POST') {
    if (!user.telegram_bot_token || !user.telegram_chat_id) {
      return json({ error: 'invalid_request', message: 'Save a Telegram bot token and chat ID first' }, 400);
    }
    await sendTelegramAlert(
      { botToken: user.telegram_bot_token, chatId: user.telegram_chat_id },
      {
        title: 'Test Alert',
        description: `Telegram alerts are configured for ${user.username}.`,
        level: 'ok',
      },
    );
    return json({ ok: true });
  }

  if (path === '/api/settings/password' && method === 'PUT') {
    let body: unknown;
    try { body = await request.json(); } catch {
      return json({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
    }
    const parsed = passwordChangeSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: 'invalid_request', message: 'New password must be at least 8 characters' }, 400);
    }
    const ok = await verifyPasswordHash(parsed.data.current_password, user.password_hash);
    if (!ok) return json({ error: 'unauthorized', message: 'Current password is incorrect' }, 401);
    const nextHash = await hashPassword(parsed.data.new_password);
    await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(nextHash, user.id).run();
    return json({ ok: true });
  }

  // ───── admin user management ─────

  if (path === '/api/users' || path.startsWith('/api/users/')) {
    if (user.role !== 'admin') {
      return json({ error: 'forbidden', message: 'Admin access required' }, 403);
    }

    if (path === '/api/users' && method === 'GET') {
      const rows = await env.DB
        .prepare(
          `SELECT u.id, u.username, u.role, u.disabled, u.created_at,
                  (SELECT COUNT(*) FROM edges e WHERE e.owner_user_id = u.id) AS edges_count
           FROM users u
           ORDER BY u.created_at ASC, u.username ASC`,
        )
        .all<{
          id: string;
          username: string;
          role: 'admin' | 'user';
          disabled: number;
          created_at: string;
          edges_count: number;
        }>();
      return json({
        users: rows.results.map((r) => ({
          id: r.id,
          username: r.username,
          role: r.role,
          disabled: r.disabled === 1,
          created_at: r.created_at,
          edges_count: Number(r.edges_count ?? 0),
        })),
      });
    }

    if (path === '/api/users' && method === 'POST') {
      let body: unknown;
      try { body = await request.json(); } catch {
        return json({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
      }
      const parsed = createUserSchema.safeParse(body);
      if (!parsed.success) {
        return json({
          error: 'invalid_request',
          message: 'Use a lowercase username (2-32 chars: a-z, 0-9, ., -, _) and password (min 8 chars)',
        }, 400);
      }
      const existing = await getUserByUsername(env.DB, parsed.data.username);
      if (existing) {
        return json({ error: 'conflict', message: 'Username is already taken' }, 409);
      }
      const id = crypto.randomUUID();
      const passwordHash = await hashPassword(parsed.data.password);
      await env.DB
        .prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)')
        .bind(id, parsed.data.username, passwordHash, parsed.data.role)
        .run();
      return json({
        user: { id, username: parsed.data.username, role: parsed.data.role, disabled: false, edges_count: 0 },
      }, 201);
    }

    const userMatch = path.match(/^\/api\/users\/([^/]+)$/);
    if (userMatch && method === 'PATCH') {
      const targetId = decodeURIComponent(userMatch[1] ?? '');
      let body: unknown;
      try { body = await request.json(); } catch {
        return json({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
      }
      const parsed = updateUserSchema.safeParse(body);
      if (!parsed.success) {
        return json({ error: 'invalid_request', message: 'Invalid update payload' }, 400);
      }
      const target = await getUserById(env.DB, targetId);
      if (!target) return json({ error: 'not_found', message: 'User not found' }, 404);
      if (target.id === user.id && parsed.data.disabled === true) {
        return json({ error: 'invalid_request', message: 'You cannot disable your own account' }, 400);
      }
      if (parsed.data.disabled !== undefined) {
        await env.DB
          .prepare('UPDATE users SET disabled = ? WHERE id = ?')
          .bind(parsed.data.disabled ? 1 : 0, target.id)
          .run();
      }
      if (parsed.data.password !== undefined) {
        const nextHash = await hashPassword(parsed.data.password);
        await env.DB
          .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
          .bind(nextHash, target.id)
          .run();
      }
      const updated = await getUserById(env.DB, target.id);
      return json({
        user: {
          id: updated!.id,
          username: updated!.username,
          role: updated!.role,
          disabled: updated!.disabled === 1,
        },
      });
    }

    if (userMatch && method === 'DELETE') {
      const targetId = decodeURIComponent(userMatch[1] ?? '');
      if (targetId === user.id) {
        return json({ error: 'invalid_request', message: 'You cannot delete your own account' }, 400);
      }
      const target = await getUserById(env.DB, targetId);
      if (!target) return json({ error: 'not_found', message: 'User not found' }, 404);
      const ownedEdges = await env.DB
        .prepare('SELECT id FROM edges WHERE owner_user_id = ?')
        .bind(target.id)
        .all<{ id: string }>();
      for (const edge of ownedEdges.results) {
        await deleteEdgeData(env.DB, edge.id);
      }
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(target.id).run();
      return json({ ok: true });
    }
  }

  // ───── ownership-scoped greenhouses (edges) ─────

  if (path === '/api/edges' && method === 'GET') {
    const rows = await env.DB
      .prepare(
        `SELECT e.id, e.name, e.last_seen_at, e.pump_state, e.db_up,
                (SELECT COUNT(*) FROM alarms a WHERE a.edge_id = e.id AND a.active = 1) AS active_alarms_count
         FROM edges e
         WHERE e.owner_user_id = ?
         ORDER BY e.created_at ASC, e.id ASC`,
      )
      .bind(user.id)
      .all<{
        id: string;
        name: string;
        last_seen_at: string | null;
        pump_state: string | null;
        db_up: number | null;
        active_alarms_count: number;
      }>();
    return json({
      edges: rows.results.map((r) => ({
        id: r.id,
        name: r.name,
        online: isOnline(r.last_seen_at, user.offline_threshold_min, nowMs),
        last_seen_at: r.last_seen_at,
        pump_state: r.pump_state ?? 'unknown',
        db_up: r.db_up === null ? null : r.db_up === 1,
        active_alarms_count: Number(r.active_alarms_count ?? 0),
      })),
    });
  }

  if (path === '/api/edges' && method === 'POST') {
    let body: unknown;
    try { body = await request.json(); } catch {
      return json({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
    }
    const parsed = provisionEdgeSchema.safeParse(body);
    if (!parsed.success) {
      return json({
        error: 'invalid_request',
        message: 'Use a lowercase edge_id (a-z, 0-9, -, _) and a non-empty name',
      }, 400);
    }
    const existing = await env.DB
      .prepare('SELECT owner_user_id FROM edges WHERE id = ?')
      .bind(parsed.data.id)
      .first<{ owner_user_id: string }>();
    if (existing && existing.owner_user_id !== user.id) {
      return json({ error: 'conflict', message: 'Edge ID is already taken' }, 409);
    }
    const apiKey = generateRandomToken(32);
    const tokenHash = await sha256Hex(apiKey);
    await env.DB
      .prepare(
        `INSERT INTO edges (id, owner_user_id, name, token_hash) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, token_hash = excluded.token_hash`,
      )
      .bind(parsed.data.id, user.id, parsed.data.name, tokenHash)
      .run();
    return json({ edge: { id: parsed.data.id, name: parsed.data.name }, api_key: apiKey }, 201);
  }

  const deleteEdgeMatch = path.match(/^\/api\/edges\/([^/]+)$/);
  if (deleteEdgeMatch && method === 'DELETE') {
    const edgeId = decodeURIComponent(deleteEdgeMatch[1] ?? '');
    const owned = await env.DB
      .prepare('SELECT id FROM edges WHERE id = ? AND owner_user_id = ?')
      .bind(edgeId, user.id)
      .first<{ id: string }>();
    if (!owned) return json({ error: 'not_found', message: 'Edge not found' }, 404);
    await deleteEdgeData(env.DB, edgeId);
    return json({ ok: true });
  }

  const statusMatch = path.match(/^\/api\/edges\/([^/]+)\/status$/);
  if (statusMatch && method === 'GET') {
    const edgeId = decodeURIComponent(statusMatch[1] ?? '');
    const edge = await env.DB
      .prepare(
        `SELECT id, name, last_seen_at, pump_state, db_up, settings_json, plant_profile_json
         FROM edges WHERE id = ? AND owner_user_id = ?`,
      )
      .bind(edgeId, user.id)
      .first<{
        id: string;
        name: string;
        last_seen_at: string | null;
        pump_state: string | null;
        db_up: number | null;
        settings_json: string | null;
        plant_profile_json: string | null;
      }>();
    if (!edge) return json({ error: 'not_found', message: 'Edge not found' }, 404);

    const [latest, alarms] = await Promise.all([
      env.DB
        .prepare(
          `SELECT node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct
           FROM readings WHERE edge_id = ? ORDER BY ts DESC LIMIT 1`,
        )
        .bind(edgeId)
        .first(),
      env.DB
        .prepare(
          `SELECT code, severity, message, since FROM alarms
           WHERE edge_id = ? AND active = 1 ORDER BY since ASC`,
        )
        .bind(edgeId)
        .all(),
    ]);

    return json({
      edge: {
        id: edge.id,
        name: edge.name,
        online: isOnline(edge.last_seen_at, user.offline_threshold_min, nowMs),
        last_seen_at: edge.last_seen_at,
        pump_state: edge.pump_state ?? 'unknown',
        db_up: edge.db_up === null ? null : edge.db_up === 1,
      },
      latest_reading: latest ?? null,
      active_alarms: alarms.results,
      settings: parseJsonOrNull(edge.settings_json),
      plant_profile: parseJsonOrNull(edge.plant_profile_json),
    });
  }

  const readingsMatch = path.match(/^\/api\/edges\/([^/]+)\/readings$/);
  if (readingsMatch && method === 'GET') {
    const edgeId = decodeURIComponent(readingsMatch[1] ?? '');
    const owned = await env.DB
      .prepare('SELECT id FROM edges WHERE id = ? AND owner_user_id = ?')
      .bind(edgeId, user.id)
      .first<{ id: string }>();
    if (!owned) return json({ error: 'not_found', message: 'Edge not found' }, 404);

    const rangeParam = url.searchParams.get('range') ?? '24h';
    const windowMs = RANGE_MS[rangeParam] ?? RANGE_MS['24h']!;
    const sinceIso = new Date(nowMs - windowMs).toISOString();

    const rows = await env.DB
      .prepare(
        `SELECT node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct
         FROM readings WHERE edge_id = ? AND ts >= ? ORDER BY ts ASC`,
      )
      .bind(edgeId, sinceIso)
      .all();

    return json({
      range: rangeParam in RANGE_MS ? rangeParam : '24h',
      readings: downsample(rows.results, MAX_CHART_POINTS),
    });
  }

  const eventsMatch = path.match(/^\/api\/edges\/([^/]+)\/events$/);
  if (eventsMatch && method === 'GET') {
    const edgeId = decodeURIComponent(eventsMatch[1] ?? '');
    const owned = await env.DB
      .prepare('SELECT id FROM edges WHERE id = ? AND owner_user_id = ?')
      .bind(edgeId, user.id)
      .first<{ id: string }>();
    if (!owned) return json({ error: 'not_found', message: 'Edge not found' }, 404);

    const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 50;

    const rows = await env.DB
      .prepare(
        `SELECT event_id AS id, ts_start, ts_end, trigger, reason, result
         FROM irrigation_events WHERE edge_id = ? ORDER BY ts_start DESC LIMIT ?`,
      )
      .bind(edgeId, limit)
      .all();

    return json({ events: rows.results });
  }

  return json({ error: 'not_found', message: 'Route not found' }, 404);
}
