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
  id: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: z.string().trim().min(1).max(100),
});

const ALLOWED_HOURS = new Set([6, 24, 168, 720]);
const MAX_SERIES_POINTS = 400;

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

function isOnline(lastSync: string | null, thresholdMin: number, nowMs: number): boolean {
  if (!lastSync) return false;
  const parsed = Date.parse(lastSync);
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
  await db.prepare('DELETE FROM nodes WHERE edge_id = ?').bind(edgeId).run();
  await db.prepare('DELETE FROM samples WHERE edge_id = ?').bind(edgeId).run();
  await db.prepare('DELETE FROM receipts WHERE edge_id = ?').bind(edgeId).run();
  await db.prepare('DELETE FROM watering WHERE edge_id = ?').bind(edgeId).run();
  await db.prepare('DELETE FROM alarm_log WHERE edge_id = ?').bind(edgeId).run();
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

  if (path === '/api/analytics' && method === 'GET') {
    const hours = Number(url.searchParams.get('hours') ?? '24');
    if (!ALLOWED_HOURS.has(hours)) return json({ error: 'invalid_range', message: 'Invalid period' }, 400);
    const from = new Date(nowMs - hours * 3_600_000).toISOString();
    const to = new Date(nowMs).toISOString();
    const sites = await env.DB.prepare(`
      SELECT e.id AS edge_id, count(s.seq) AS samples, avg(s.t) AS t, avg(s.rh) AS rh,
             avg(s.soil_pct) AS soil_pct, avg(s.light_pct) AS light_pct,
             (SELECT count(*) FROM watering WHERE edge_id=e.id AND ts_start BETWEEN ? AND ?) AS runs,
             (SELECT count(*) FROM alarm_log WHERE edge_id=e.id AND since BETWEEN ? AND ?) AS alerts
      FROM edges e LEFT JOIN samples s ON s.edge_id=e.id AND s.ts BETWEEN ? AND ?
      WHERE e.owner_user_id=? GROUP BY e.id ORDER BY e.id
    `).bind(from, to, from, to, from, to, user.id).all();
    return json({ sites: sites.results });
  }

  if (path === '/api/edges' && method === 'GET') {
    const edgeRows = await env.DB
      .prepare(
        `SELECT id, name, last_sync, status_json
         FROM edges
         WHERE owner_user_id = ?
         ORDER BY created_at ASC, id ASC`,
      )
      .bind(user.id)
      .all<{
        id: string;
        name: string;
        last_sync: string | null;
        status_json: string | null;
      }>();

    const edges = await Promise.all(
      edgeRows.results.map(async (e) => {
        const nodeRows = await env.DB
          .prepare(
            `SELECT s.node_id, s.ts, s.t, s.rh, s.soil_pct, s.light_pct, s.soil_raw, s.light_raw
             FROM nodes n
             JOIN samples s ON s.seq = n.latest_seq
             WHERE n.edge_id = ?
             ORDER BY n.node_id ASC`,
          )
          .bind(e.id)
          .all();
        return {
          id: e.id,
          name: e.name,
          last_sync: e.last_sync,
          online: isOnline(e.last_sync, user.offline_threshold_min, nowMs),
          status: parseJsonOrNull(e.status_json),
          nodes: nodeRows.results,
        };
      }),
    );

    return json({ now: nowMs, edges });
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
        message: 'Use an edge_id with letters, digits, - or _ (max 64 chars) and a non-empty name',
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

  const historyMatch = path.match(/^\/api\/edges\/([^/]+)\/history$/);
  if (historyMatch && method === 'GET') {
    const edgeId = decodeURIComponent(historyMatch[1] ?? '');
    const owned = await env.DB
      .prepare('SELECT id FROM edges WHERE id = ? AND owner_user_id = ?')
      .bind(edgeId, user.id)
      .first<{ id: string }>();
    if (!owned) return json({ error: 'not_found', message: 'Edge not found' }, 404);

    const rawHours = Number.parseInt(url.searchParams.get('hours') ?? '24', 10);
    const hours = ALLOWED_HOURS.has(rawHours) ? rawHours : 24;
    const node = url.searchParams.get('node') ?? '';
    const fromIso = new Date(nowMs - hours * 3_600_000).toISOString();
    const toIso = new Date(nowMs).toISOString();
    const bucketS = Math.max(60, hours * 10);

    const [readingsRows, wateringRows, alertsRows, runs] = await Promise.all([
      node
        ? env.DB
            .prepare(
              `SELECT min(ts) AS ts,
                      round(avg(soil_pct), 2) AS soil_pct,
                      round(avg(t), 2) AS t,
                      round(avg(rh), 2) AS rh,
                      round(avg(light_pct), 2) AS light_pct
               FROM samples
               WHERE edge_id = ? AND node_id = ? AND ts BETWEEN ? AND ?
               GROUP BY unixepoch(ts) / CAST(? AS INTEGER)
               ORDER BY ts ASC`,
            )
            .bind(edgeId, node, fromIso, toIso, bucketS)
            .all()
        : Promise.resolve({ results: [] }),
      env.DB
        .prepare(
          `SELECT session_id, ts_start, ts_end, trigger_type, result, reason
           FROM watering
           WHERE edge_id = ?
           ORDER BY ts_start DESC
           LIMIT 50`,
        )
        .bind(edgeId)
        .all(),
      env.DB
        .prepare(
          `SELECT code, since, message, severity, cleared_at
           FROM alarm_log
           WHERE edge_id = ?
           ORDER BY since DESC
           LIMIT 50`,
        )
        .bind(edgeId)
        .all(),
      env.DB.prepare(`
        SELECT min(ts_start) AS ts, count(*) AS n FROM watering
        WHERE edge_id=? AND ts_start BETWEEN ? AND ?
        GROUP BY unixepoch(ts_start) / CAST(? AS INTEGER) ORDER BY min(ts_start)
      `).bind(edgeId, fromIso, toIso, bucketS).all(),
    ]);

    return json({
      runs: runs.results,
      readings: downsample(readingsRows.results, MAX_SERIES_POINTS),
      watering: wateringRows.results,
      alerts: alertsRows.results,
      now: nowMs,
    });
  }

  return json({ error: 'not_found', message: 'Route not found' }, 404);
}
