import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../server.js';
import { openCloud } from '../database.js';

const keys = { west: randomUUID(), east: randomUUID() };
const viewer = randomUUID();
const status = { pump: 'off', db: true, auto: true, low: 30, high: 60, stale_s: 900, alarms: [] };
const date = new Date(Date.now() - 2000).toISOString();
const event = (kind, data) => ({ kind, payload: { event_id: randomUUID(), data } });
const reading = (overrides) =>
  event('v1.reading', {
    node_id: 'node-a',
    ts: date,
    t: 25,
    rh: 77,
    soil_pct: 32,
    light_pct: 56,
    soil_raw: 2424,
    light_raw: 2293,
    ...overrides,
  });
const send = (app, edge_id, events, key = keys[edge_id]) =>
  app.inject({
    method: 'POST',
    url: '/api/ingest',
    headers: { authorization: 'Bearer ' + key },
    payload: { edge_id, status, events },
  });
async function signIn(app) {
  const response = await app.inject({ method: 'POST', url: '/api/login', payload: { key: viewer } });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['set-cookie'], /HttpOnly; SameSite=Strict/);
  return { cookie: response.headers['set-cookie'].split(';')[0] };
}
function setup(t) {
  const app = createCloud({ viewer, keys, path: ':memory:' });
  t.after(() => app.close());
  return app;
}

test('viewer, ingest and per-site keys are separate and logout revokes the session', async (t) => {
  const app = setup(t);
  assert.equal((await app.inject('/api/edges')).statusCode, 401);
  assert.equal((await send(app, 'east', [], keys.west)).statusCode, 401);
  assert.equal((await send(app, 'west', [], viewer)).statusCode, 401);
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/login', payload: { key: keys.west } })).statusCode,
    401,
  );
  const headers = await signIn(app);
  assert.equal((await app.inject({ url: '/api/edges', headers })).statusCode, 200);
  await app.inject({ method: 'POST', url: '/api/logout', headers });
  assert.equal((await app.inject({ url: '/api/edges', headers })).statusCode, 401);
});

test('invalid batches have no side effects, duplicate delivery is acknowledged once per row', async (t) => {
  const app = setup(t);
  const headers = await signIn(app);
  const first = reading();
  const bad = await send(app, 'west', [first, reading({ soil_pct: 200 })]);
  assert.equal(bad.statusCode, 400);
  assert.deepEqual((await app.inject({ url: '/api/edges', headers })).json().edges, []);
  for (let i = 0; i < 2; i++)
    assert.deepEqual((await send(app, 'west', [first])).json().accepted, [first.payload.event_id]);
  await send(app, 'west', [reading({ soil_pct: 62 })]);
  const rows = (await app.inject({ url: '/api/history?edge=west&node=node-a', headers })).json().readings;
  assert.equal(rows[0].soil_pct, 47);
});

test('out-of-order arrivals, partial data and identical node ids on two sites remain separate', async (t) => {
  const app = setup(t);
  const headers = await signIn(app);
  await send(app, 'west', [
    reading(),
    reading({ ts: new Date(Date.now() - 3600000).toISOString(), soil_pct: 90 }),
  ]);
  await send(app, 'east', [
    reading({ soil_pct: null, light_pct: null, light_raw: null, soil_raw: null, t: 0 }),
  ]);
  const { edges } = (await app.inject({ url: '/api/edges', headers })).json();
  assert.equal(edges[0].nodes[0].t, 0);
  assert.equal(edges[0].nodes[0].soil_pct, null);
  assert.equal(edges[1].nodes[0].soil_pct, 32);
  assert.equal((await app.inject({ url: '/api/history?edge=west&hours=0', headers })).statusCode, 400);
});

test('a replayed start cannot reopen a closed irrigation session', () => {
  const db = openCloud(':memory:');
  try {
    const run = {
      id: 1,
      ts_start: date,
      ts_end: null,
      trigger: 'manual',
      result: 'running',
      reason: 'operator',
    };
    const stop = { ...run, ts_end: new Date().toISOString(), result: 'stopped' };
    db.ingest({
      edge_id: 'east',
      status,
      events: [event('v1.irrigation', stop), event('v1.irrigation', run)],
    });
    const rows = db.detail('east', '', 24).watering;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].result, 'stopped');
  } finally {
    db.close();
  }
});

test('rollback includes receipts, samples, and the heartbeat', () => {
  const db = openCloud(':memory:');
  try {
    const good = reading();
    assert.throws(() => db.ingest({ edge_id: 'east', status, events: [good, reading({ soil_pct: -2 })] }));
    assert.deepEqual(db.overview(), []);
    db.ingest({ edge_id: 'east', status, events: [good] });
    assert.equal(db.overview()[0].nodes.length, 1);
  } finally {
    db.close();
  }
});

test('alarm history, sample identity and site status survive restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sprout-cloud-'));
  const path = join(dir, 'test.sqlite');
  let app = createCloud({ path, viewer, keys });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const alarm = { code: 'sensor_stale', since: date, message: 'Late', severity: 'warn', cleared_at: null };
  const first = reading();
  const initial = [
    first,
    event('v1.alarm', alarm),
    event('v1.alarm', { ...alarm, cleared_at: new Date().toISOString() }),
  ];
  assert.equal((await send(app, 'west', initial)).statusCode, 200);
  await app.close();
  app = createCloud({ path, viewer, keys });
  await send(app, 'west', [...initial, reading({ soil_pct: 64 })]);
  const headers = await signIn(app);
  const detail = (await app.inject({ url: '/api/history?edge=west&node=node-a', headers })).json();
  assert.equal(detail.readings[0].soil_pct, 48);
  assert.equal(detail.alerts.length, 1);
  assert.ok(detail.alerts[0].cleared_at);
});

test('analytics separates sites, excludes old samples and includes pump markers', async (t) => {
  const app = setup(t);
  assert.equal((await app.inject('/api/analytics')).statusCode, 401);
  const headers = await signIn(app);
  const old = new Date(Date.now() - 8 * 3600000).toISOString();
  await send(app, 'east', []);
  await send(app, 'west', [
    reading({ ts: old, t: 15 }),
    reading({}),
    event('v1.irrigation', {
      id: 1,
      ts_start: date,
      ts_end: null,
      trigger: 'manual',
      reason: 'operator',
      result: 'running',
    }),
  ]);
  const get = async (url) => (await app.inject({ url, headers })).json();
  const { sites } = await get('/api/analytics?hours=6');
  assert.equal(sites[0].samples, 0);
  assert.equal(sites[1].t, 25);
  assert.equal(sites[1].runs, 1);
  assert.equal((await get('/api/analytics?hours=24')).sites[1].t, 20);
  assert.equal((await get('/api/history?edge=west&node=node-a')).runs[0].n, 1);
  assert.equal((await app.inject({ url: '/api/analytics?hours=0', headers })).statusCode, 400);
});

test('weekly history aggregates a whole day of minute samples into at most 53 intervals', () => {
  const db = openCloud(':memory:');
  try {
    const end = Date.now();
    const events = Array.from({ length: 1440 }, (_, i) =>
      reading({ ts: new Date(end - (i + 1) * 60000).toISOString() }),
    );
    db.ingest({ edge_id: 'west', status, events });
    const rows = db.detail('west', 'node-a', 168).readings;
    assert.ok(rows.length >= 52 && rows.length <= 53);
    assert.equal(rows[0].ts, events.at(-1).payload.data.ts);
  } finally {
    db.close();
  }
});
