import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../server.js';
import { openSqlite, migrateSqlite } from '../../edge/dist/infrastructure/database/sqlite.js';
import { SqliteRepo } from '../../edge/dist/infrastructure/database/sqlite-repo.js';
import { createCloudGateway } from '../../edge/dist/integrations/cloud/gateway.js';
import { pumpOutbox } from '../../edge/dist/integrations/cloud/outbox.js';
import { loadConfig } from '../../edge/dist/config/index.js';

test('a lost HTTP acknowledgement and an Edge restart do not duplicate telemetry or irrigation', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sprout-delivery-'));
  const path = join(directory, 'edge.sqlite');
  const keys = { lab: randomUUID() },
    viewer = randomUUID();
  const cloud = createCloud({ path: join(directory, 'cloud.sqlite'), keys, viewer, secure: false });
  let db = openSqlite(path);
  t.after(async () => {
    db.close();
    await cloud.close();
    rmSync(directory, { recursive: true, force: true });
  });
  migrateSqlite(db);
  let repo = new SqliteRepo(db, { sync: true });
  const status = async () => ({
    pump: 'off',
    db: true,
    auto: false,
    low: 30,
    high: 60,
    stale_s: 900,
    alarms: [],
  });
  const url = await cloud.listen({ host: '127.0.0.1', port: 0 });
  const cfg = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ENABLED: 'true',
    CLOUD_EDGE_ID: 'lab',
    CLOUD_URL: url,
    CLOUD_TOKEN: keys.lab,
  });
  const gateway = createCloudGateway(cfg, status);
  const ts = new Date(Date.now() - 1000).toISOString();
  const measurement = {
    ts,
    node_id: 'node-1',
    soil_pct: 32,
    soil_raw: 2424,
    light_pct: 50,
    light_raw: 2048,
    t: null,
    rh: null,
  };
  await repo.insertReading(measurement);
  const id = await repo.insertEvent({
    ts_start: ts,
    ts_end: null,
    trigger: 'manual',
    reason: 'test',
    result: 'running',
  });
  await repo.updateEvent(id, { ts_end: new Date().toISOString(), result: 'stopped' });
  await repo.saveAlarm({ code: 'sensor_stale', message: 'Late', severity: 'warn', since: ts });
  await repo.saveAlarm({ code: 'sensor_stale', cleared: true });
  const rejected = createCloudGateway({ ...cfg, CLOUD_TOKEN: randomUUID() }, status);
  await assert.rejects(pumpOutbox({ repo, gateway: rejected }), /401/);
  const pending = await repo.pendingOutbox(100);
  assert.equal(pending.length, 5);
  // Cloud commits. A power loss prevents Edge marking its outbox as sent.
  const ack = await gateway.push(pending);
  assert.equal(ack.sentIds.length, 5);
  db.close();
  db = openSqlite(path);
  migrateSqlite(db);
  repo = new SqliteRepo(db, { sync: true });
  await repo.insertReading({ ...measurement, soil_pct: 68, soil_raw: 1776 });
  assert.equal(await pumpOutbox({ repo, gateway }), 6);
  assert.deepEqual(await repo.pendingOutbox(100), []);
  const login = await cloud.inject({ method: 'POST', url: '/api/login', payload: { key: viewer } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const reply = await cloud.inject({ url: '/api/history?edge=lab&node=node-1', headers: { cookie } });
  const history = reply.json();
  assert.equal(history.readings[0].soil_pct, 50);
  assert.equal(history.readings[0].t, null);
  assert.equal(history.watering.length, 1);
  assert.equal(history.watering[0].result, 'stopped');
  assert.equal(history.alerts.length, 1);
  assert.ok(history.alerts[0].cleared_at);
});
