import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleScheduled } from '../src/cron.js';
import type { Env } from '../src/env.js';
import worker from '../src/index.js';
import { createTestD1 } from './d1-shim.js';

function createCtx(): { ctx: ExecutionContext; flush: () => Promise<void> } {
  const tasks: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) { tasks.push(p); },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    async flush() { await Promise.allSettled(tasks); },
  };
}

function jsonReq(url: string, method: string, body?: unknown, cookie?: string, bearer?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function setupAdmin() {
  const { db, raw } = createTestD1();
  const env: Env = { DB: db };
  const { ctx } = createCtx();
  const res = await worker.fetch(
    jsonReq('https://cloud.example/api/auth/setup', 'POST', { username: 'admin', password: 'admin-password-1' }),
    env,
    ctx,
  );
  const adminCookie = res.headers.get('Set-Cookie')!;
  const admin = (await res.json() as { user: { id: string; username: string; role: string } }).user;
  return { env, raw, adminCookie, admin };
}

async function createAndLoginUser(env: Env, adminCookie: string, username: string, password: string) {
  const { ctx } = createCtx();
  const created = await worker.fetch(
    jsonReq('https://cloud.example/api/users', 'POST', { username, password, role: 'user' }, adminCookie),
    env,
    ctx,
  );
  expect(created.status).toBe(201);
  const user = (await created.json() as { user: { id: string; username: string; role: string } }).user;
  const login = await worker.fetch(
    jsonReq('https://cloud.example/api/auth/login', 'POST', { username, password }),
    env,
    ctx,
  );
  expect(login.status).toBe(200);
  const cookie = login.headers.get('Set-Cookie')!;
  return { user, cookie };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cloud worker (multi-user ownership)', () => {
  it('supports first-run admin setup, rejects duplicate setup, and enforces login', async () => {
    const { db } = createTestD1();
    const env: Env = { DB: db };
    const { ctx } = createCtx();

    const initial = await worker.fetch(new Request('https://cloud.example/api/auth/session'), env, ctx);
    expect(await initial.json()).toEqual({ setup_required: true, authenticated: false, user: null });

    const setupRes = await worker.fetch(
      jsonReq('https://cloud.example/api/auth/setup', 'POST', { username: 'Admin', password: 'admin-password-1' }),
      env,
      ctx,
    );
    expect(setupRes.status).toBe(200);
    const setupJson = await setupRes.json() as { authenticated: boolean; user: { username: string; role: string } };
    expect(setupJson.authenticated).toBe(true);
    expect(setupJson.user.username).toBe('admin');
    expect(setupJson.user.role).toBe('admin');

    const dup = await worker.fetch(
      jsonReq('https://cloud.example/api/auth/setup', 'POST', { username: 'other', password: 'other-password-1' }),
      env,
      ctx,
    );
    expect(dup.status).toBe(409);

    const badLogin = await worker.fetch(
      jsonReq('https://cloud.example/api/auth/login', 'POST', { username: 'admin', password: 'wrong' }),
      env,
      ctx,
    );
    expect(badLogin.status).toBe(401);

    const unauth = await worker.fetch(new Request('https://cloud.example/api/edges'), env, ctx);
    expect(unauth.status).toBe(401);
  });

  it('isolates greenhouses between admin and users and restricts /api/users to admins', async () => {
    const { env, adminCookie } = await setupAdmin();
    const { user: alice, cookie: aliceCookie } = await createAndLoginUser(env, adminCookie, 'alice', 'alice-password-1');
    const { ctx } = createCtx();

    // Non-admin cannot access user management
    const denied = await worker.fetch(jsonReq('https://cloud.example/api/users', 'GET', undefined, aliceCookie), env, ctx);
    expect(denied.status).toBe(403);

    // Admin provisions gh-admin; Alice provisions gh-alice
    const adminEdge = await worker.fetch(
      jsonReq('https://cloud.example/api/edges', 'POST', { id: 'gh-admin', name: 'Admin GH' }, adminCookie),
      env,
      ctx,
    );
    expect(adminEdge.status).toBe(201);
    const adminKey = (await adminEdge.json() as { api_key: string }).api_key;

    const aliceEdge = await worker.fetch(
      jsonReq('https://cloud.example/api/edges', 'POST', { id: 'gh-alice', name: 'Alice GH' }, aliceCookie),
      env,
      ctx,
    );
    expect(aliceEdge.status).toBe(201);

    // Each user sees only their own greenhouse (admin does NOT see Alice's)
    const adminList = await (await worker.fetch(jsonReq('https://cloud.example/api/edges', 'GET', undefined, adminCookie), env, ctx)).json() as { edges: { id: string }[] };
    const aliceList = await (await worker.fetch(jsonReq('https://cloud.example/api/edges', 'GET', undefined, aliceCookie), env, ctx)).json() as { edges: { id: string }[] };
    expect(adminList.edges.map((e) => e.id)).toEqual(['gh-admin']);
    expect(aliceList.edges.map((e) => e.id)).toEqual(['gh-alice']);

    // Alice cannot read, overwrite, or delete Admin's greenhouse
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges/gh-admin/status', 'GET', undefined, aliceCookie), env, ctx)).status).toBe(404);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges/gh-admin/readings', 'GET', undefined, aliceCookie), env, ctx)).status).toBe(404);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges/gh-admin/events', 'GET', undefined, aliceCookie), env, ctx)).status).toBe(404);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges/gh-admin', 'DELETE', undefined, aliceCookie), env, ctx)).status).toBe(404);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges', 'POST', { id: 'gh-admin', name: 'Hijack' }, aliceCookie), env, ctx)).status).toBe(409);

    // Admin token cannot ingest for Alice's edge
    const badIngest = await worker.fetch(
      jsonReq('https://cloud.example/api/ingest', 'POST', {
        edge_id: 'gh-alice',
        sent_at: '2026-12-20T12:00:00.000Z',
        events: [{ id: 1, ts: '2026-12-20T12:00:00.000Z', kind: 'heartbeat', payload: { ts: '2026-12-20T12:00:00.000Z', pump_state: 'off', db_up: true } }],
      }, undefined, adminKey),
      env,
      ctx,
    );
    expect(badIngest.status).toBe(403);

    // Disabling Alice immediately invalidates her session
    const disable = await worker.fetch(
      jsonReq(`https://cloud.example/api/users/${alice.id}`, 'PATCH', { disabled: true }, adminCookie),
      env,
      ctx,
    );
    expect(disable.status).toBe(200);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges', 'GET', undefined, aliceCookie), env, ctx)).status).toBe(401);
  });

  it('routes Telegram alerts to each greenhouse owner independently and prunes old readings', async () => {
    const { env, raw, adminCookie } = await setupAdmin();
    const { cookie: aliceCookie } = await createAndLoginUser(env, adminCookie, 'alice', 'alice-password-1');
    const mockFetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', mockFetch);

    // Configure distinct Telegram bots/chats for admin and alice
    const { ctx: c1 } = createCtx();
    await worker.fetch(
      jsonReq('https://cloud.example/api/settings', 'PUT', {
        telegram_enabled: true,
        telegram_bot_token: '111:admin-bot',
        telegram_chat_id: '1001',
        offline_threshold_min: 5,
      }, adminCookie),
      env,
      c1,
    );
    await worker.fetch(
      jsonReq('https://cloud.example/api/settings', 'PUT', {
        telegram_enabled: true,
        telegram_bot_token: '222:alice-bot',
        telegram_chat_id: '2002',
        offline_threshold_min: 10,
      }, aliceCookie),
      env,
      c1,
    );

    const aliceEdge = await (await worker.fetch(
      jsonReq('https://cloud.example/api/edges', 'POST', { id: 'gh-alice', name: 'Alice GH' }, aliceCookie),
      env,
      c1,
    )).json() as { api_key: string };

    // Alarm on Alice's greenhouse notifies ONLY Alice's Telegram
    const { ctx: c2, flush } = createCtx();
    const res = await worker.fetch(
      jsonReq('https://cloud.example/api/ingest', 'POST', {
        edge_id: 'gh-alice',
        sent_at: '2026-12-20T12:00:00.000Z',
        events: [
          { id: 1, ts: '2026-12-20T12:00:00.000Z', kind: 'reading', payload: { node_id: 's1', ts: '2026-12-20T12:00:00.000Z', t: 22, rh: 55, light_raw: 1000, soil_raw: 2000, soil_pct: 50, light_pct: 50 } },
          { id: 2, ts: '2026-12-20T12:00:01.000Z', kind: 'alarm', payload: { code: 'sensor_stale', severity: 'critical', message: 'Stale', since: '2026-12-20T12:00:01.000Z', active: true } },
        ],
      }, undefined, aliceEdge.api_key),
      env,
      c2,
    );
    await flush();
    expect(res.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.telegram.org/bot222:alice-bot/sendMessage');
    expect(JSON.parse(String(init.body))).toMatchObject({ chat_id: '2002' });

    // Cron respects Alice's 10-min threshold (not alerted at 7 min, alerted at 12 min) and prunes >365d
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    raw.prepare('UPDATE edges SET last_seen_at = ? WHERE id = ?').run(new Date(nowMs - 7 * 60_000).toISOString(), 'gh-alice');
    raw.prepare(
      'INSERT INTO readings (edge_id, outbox_id, node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('gh-alice', 99, 's1', new Date(nowMs - 370 * 86_400_000).toISOString(), 20, 50, 1000, 2000, 50, 50);

    const cronEarly = await handleScheduled(env, nowMs);
    expect(cronEarly.offlineAlerted).toEqual([]);
    expect(cronEarly.prunedReadings).toBe(1);

    const cronLate = await handleScheduled(env, nowMs + 5 * 60_000);
    expect(cronLate.offlineAlerted).toEqual(['gh-alice']);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const [offlineUrl] = mockFetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(offlineUrl).toBe('https://api.telegram.org/bot222:alice-bot/sendMessage');
  });
});
