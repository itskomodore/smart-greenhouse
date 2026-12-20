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

const sampleStatus = {
  pump: 'off' as const,
  db: true,
  auto: true,
  low: 30,
  high: 60,
  stale_s: 900,
  alarms: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('unified sprout cloud worker', () => {
  it('supports first-run admin setup, login, duplicate setup rejection, and security headers', async () => {
    const { db } = createTestD1();
    const env: Env = { DB: db };
    const { ctx } = createCtx();

    const health = await worker.fetch(new Request('https://cloud.example/healthz'), env, ctx);
    expect(health.status).toBe(200);
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(health.headers.get('content-security-policy')).toContain("default-src 'self'");

    const initial = await worker.fetch(new Request('https://cloud.example/api/auth/session'), env, ctx);
    expect(await initial.json()).toEqual({ setup_required: true, authenticated: false, user: null });

    const setupRes = await worker.fetch(
      jsonReq('https://cloud.example/api/auth/setup', 'POST', { username: 'Admin', password: 'admin-password-1' }),
      env,
      ctx,
    );
    expect(setupRes.status).toBe(200);
    expect((await setupRes.json() as { user: { username: string; role: string } }).user).toMatchObject({
      username: 'admin',
      role: 'admin',
    });

    const dup = await worker.fetch(
      jsonReq('https://cloud.example/api/auth/setup', 'POST', { username: 'other', password: 'other-password-1' }),
      env,
      ctx,
    );
    expect(dup.status).toBe(409);

    expect((await worker.fetch(new Request('https://cloud.example/api/edges'), env, ctx)).status).toBe(401);
  });

  it('isolates greenhouses across users and restricts /api/users to admins', async () => {
    const { env, adminCookie } = await setupAdmin();
    const { user: alice, cookie: aliceCookie } = await createAndLoginUser(env, adminCookie, 'alice', 'alice-password-1');
    const { ctx } = createCtx();

    expect((await worker.fetch(jsonReq('https://cloud.example/api/users', 'GET', undefined, aliceCookie), env, ctx)).status).toBe(403);

    const adminEdge = await (await worker.fetch(
      jsonReq('https://cloud.example/api/edges', 'POST', { id: 'gh-admin', name: 'Admin GH' }, adminCookie),
      env,
      ctx,
    )).json() as { api_key: string };
    await worker.fetch(
      jsonReq('https://cloud.example/api/edges', 'POST', { id: 'gh-alice', name: 'Alice GH' }, aliceCookie),
      env,
      ctx,
    );

    const adminList = await (await worker.fetch(jsonReq('https://cloud.example/api/edges', 'GET', undefined, adminCookie), env, ctx)).json() as { edges: { id: string }[] };
    const aliceList = await (await worker.fetch(jsonReq('https://cloud.example/api/edges', 'GET', undefined, aliceCookie), env, ctx)).json() as { edges: { id: string }[] };
    expect(adminList.edges.map((e) => e.id)).toEqual(['gh-admin']);
    const analytics = await worker.fetch(jsonReq('https://cloud.example/api/analytics', 'GET', undefined, aliceCookie), env, ctx);
    expect(await analytics.json()).toMatchObject({ sites: [{ edge_id: 'gh-alice', samples: 0 }] });
    expect(aliceList.edges.map((e) => e.id)).toEqual(['gh-alice']);

    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges/gh-admin/history?hours=24', 'GET', undefined, aliceCookie), env, ctx)).status).toBe(404);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges/gh-admin', 'DELETE', undefined, aliceCookie), env, ctx)).status).toBe(404);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges', 'POST', { id: 'gh-admin', name: 'Hijack' }, aliceCookie), env, ctx)).status).toBe(409);

    const mismatch = await worker.fetch(
      jsonReq('https://cloud.example/api/ingest', 'POST', { edge_id: 'gh-alice', status: sampleStatus, events: [] }, undefined, adminEdge.api_key),
      env,
      ctx,
    );
    expect(mismatch.status).toBe(403);

    await worker.fetch(jsonReq(`https://cloud.example/api/users/${alice.id}`, 'PATCH', { disabled: true }, adminCookie), env, ctx);
    expect((await worker.fetch(jsonReq('https://cloud.example/api/edges', 'GET', undefined, aliceCookie), env, ctx)).status).toBe(401);
  });

  it('ingests v1.* events with UUID dedup, partial readings, multi-node history, and per-user Telegram alerts', async () => {
    const { env, raw, adminCookie } = await setupAdmin();
    const { cookie: aliceCookie } = await createAndLoginUser(env, adminCookie, 'alice', 'alice-password-1');
    const mockFetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', mockFetch);

    const { ctx: c1 } = createCtx();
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

    const nowIso = new Date().toISOString();
    const e1 = '11111111-1111-4111-8111-111111111111';
    const e2 = '22222222-2222-4222-8222-222222222222';
    const e3 = '33333333-3333-4333-8333-333333333333';
    const e4 = '44444444-4444-4444-8444-444444444444';
    const e5 = '55555555-5555-4555-8555-555555555555';

    const batch = {
      edge_id: 'gh-alice',
      status: sampleStatus,
      events: [
        {
          kind: 'v1.reading',
          payload: {
            event_id: e1,
            data: { node_id: 's1', ts: nowIso, t: 22.5, rh: 54.0, soil_pct: 45, light_pct: 60, soil_raw: 2200, light_raw: 1600 },
          },
        },
        {
          kind: 'v1.reading',
          payload: {
            event_id: e2,
            data: { node_id: 's2', ts: nowIso, t: null, rh: null, soil_pct: 38, light_pct: 70, soil_raw: 2400, light_raw: 1200 },
          },
        },
        {
          kind: 'v1.irrigation',
          payload: {
            event_id: e3,
            data: { id: 7, ts_start: nowIso, ts_end: nowIso, trigger: 'auto', result: 'completed', reason: 'soil dry' },
          },
        },
        {
          kind: 'v1.alarm',
          payload: {
            event_id: e4,
            data: { code: 'sensor_stale', message: 'No reading', since: nowIso, severity: 'critical', cleared_at: null },
          },
        },
      ],
    };

    const send = async (payload: unknown) => {
      const { ctx, flush } = createCtx();
      const res = await worker.fetch(jsonReq('https://cloud.example/api/ingest', 'POST', payload, undefined, aliceEdge.api_key), env, ctx);
      await flush();
      return res;
    };

    const first = await send(batch);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ accepted: [e1, e2, e3, e4] });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.telegram.org/bot222:alice-bot/sendMessage');
    expect(JSON.parse(String(init.body))).toMatchObject({ chat_id: '2002' });

    // Replaying the same UUIDs is strictly idempotent
    const replay = await send(batch);
    expect(replay.status).toBe(200);
    expect(raw.prepare('SELECT COUNT(*) AS c FROM samples').get()).toEqual({ c: 2 });
    expect(raw.prepare('SELECT COUNT(*) AS c FROM watering').get()).toEqual({ c: 1 });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Clear alarm -> Telegram cleared alert
    await send({
      edge_id: 'gh-alice',
      status: sampleStatus,
      events: [{
        kind: 'v1.alarm',
        payload: {
          event_id: e5,
          data: { code: 'sensor_stale', message: 'Recovered', since: nowIso, severity: 'critical', cleared_at: nowIso },
        },
      }],
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Multi-node overview & history
    const { ctx } = createCtx();
    const overview = await (await worker.fetch(jsonReq('https://cloud.example/api/edges', 'GET', undefined, aliceCookie), env, ctx)).json() as { edges: { nodes: { node_id: string }[] }[] };
    expect(overview.edges[0]?.nodes.map((n) => n.node_id)).toEqual(['s1', 's2']);

    const hist = await (await worker.fetch(jsonReq('https://cloud.example/api/edges/gh-alice/history?node=s2&hours=24', 'GET', undefined, aliceCookie), env, ctx)).json() as {
      readings: { soil_pct: number; t: number | null }[];
      watering: { session_id: number }[];
      alerts: { cleared_at: string | null }[];
    };
    expect(hist).toMatchObject({ runs: [{ n: 1 }] });
    const stats = await worker.fetch(jsonReq('https://cloud.example/api/analytics?hours=24', 'GET', undefined, aliceCookie), env, ctx);
    expect(await stats.json()).toMatchObject({ sites: [{ edge_id: 'gh-alice', samples: 2, runs: 1, t: 22.5 }] });
    expect(hist.readings[0]?.soil_pct).toBe(38);
    expect(hist.readings[0]?.t).toBeNull();
    expect(hist.watering[0]?.session_id).toBe(7);
    expect(hist.alerts[0]?.cleared_at).not.toBeNull();

    // Cron respects Alice's 10-min offline threshold and prunes non-latest samples >365d
    const nowMs = Date.now();
    raw.prepare('UPDATE edges SET last_sync = ? WHERE id = ?').run(new Date(nowMs - 7 * 60_000).toISOString(), 'gh-alice');
    raw.prepare('INSERT INTO receipts (edge_id, event_id, received_at) VALUES (?, ?, ?)').run('gh-alice', 'old-evt', new Date(nowMs - 370 * 86_400_000).toISOString());
    raw.prepare('INSERT INTO samples (edge_id, event_id, node_id, ts, t, rh, soil_pct, light_pct, soil_raw, light_raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('gh-alice', 'old-evt', 's1', new Date(nowMs - 370 * 86_400_000).toISOString(), 20, 50, 50, 50, 2000, 2000);

    const cronEarly = await handleScheduled(env, nowMs);
    expect(cronEarly.offlineAlerted).toEqual([]);
    expect(cronEarly.prunedSamples).toBe(1);
    expect(cronEarly.prunedReceipts).toBe(1);

    const cronLate = await handleScheduled(env, nowMs + 5 * 60_000);
    expect(cronLate.offlineAlerted).toEqual(['gh-alice']);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
