import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadConfig } from '../../../src/config/index.js';
import { migrateSqlite, openSqlite } from '../../../src/infrastructure/database/sqlite.js';
import { SqliteRepo } from '../../../src/infrastructure/database/sqlite-repo.js';
import { pumpOutbox } from '../../../src/integrations/cloud/outbox.js';
import { createGardenRepository } from '../../../src/modules/plants/repositories/garden.repository.js';
import {
  authHeader,
  buildHarness,
  makeCommand,
  makeReading,
  roleHeader,
} from '../../support/api/test-support.js';

let db: ReturnType<typeof openSqlite>;
let repo: SqliteRepo;
beforeEach(() => {
  db = openSqlite(':memory:');
  migrateSqlite(db);
  repo = new SqliteRepo(db, { sync: true });
});
afterEach(() => db.close());

it('separates two nodes, protects mutations, prevents duplicate assignments and preserves samples on removal', async () => {
  await repo.insertReading(makeReading({ node_id: 'a', soil_pct: 32 }));
  await repo.insertReading(makeReading({ node_id: 'b', soil_pct: 65 }));
  const gardenStore = createGardenRepository(db);
  const h = await buildHarness({ gardenStore });
  const { app } = h.api;
  const body = { name: 'Basil', location: 'Kitchen', species: '', device_uid: 'a' };
  const url = '/api/garden';
  try {
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    for (const role of ['viewer', 'operator'] as const) {
      expect(
        (await app.inject({ method: 'POST', url, headers: roleHeader(role), payload: body })).statusCode,
      ).toBe(403);
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: authHeader,
          payload: { ...body, device_uid: 'unknown' },
        })
      ).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: 'POST', url, headers: authHeader, payload: body })).statusCode).toBe(
      200,
    );
    expect((await app.inject({ method: 'POST', url, headers: authHeader, payload: body })).statusCode).toBe(
      409,
    );
    const result = (await app.inject({ method: 'GET', url, headers: roleHeader('viewer') })).json();
    expect(result.plants).toEqual([{ ...body, id: 1 }]);
    expect(result.devices).toMatchObject([
      { uid: 'a', reading: { soil_pct: 32 } },
      { uid: 'b', reading: { soil_pct: 65 } },
    ]);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: url + '/1',
          headers: authHeader,
          payload: { ...body, device_uid: 'b' },
        })
      ).statusCode,
    ).toBe(200);
    expect(createGardenRepository(db).list().plants[0]?.device_uid).toBe('b');
    expect((await app.inject({ method: 'DELETE', url: url + '/1', headers: authHeader })).statusCode).toBe(
      200,
    );
    expect(gardenStore.list().plants).toEqual([]);
    expect(gardenStore.list().devices).toHaveLength(2);
    const c = makeCommand({ state: 'expired' });
    h.repo.commands.set(c.id, c);
    const response = await app.inject({ method: 'GET', url: '/api/commands/' + c.id, headers: authHeader });
    expect(response.json()).toMatchObject({ id: c.id, state: 'expired' });
  } finally {
    await h.api.close();
  }
});

it('purges all old telemetry, preserving fresh measurements and unsent messages', async () => {
  const old = new Date(Date.now() - 3 * 86400000).toISOString();
  const fresh = new Date().toISOString();
  await repo.insertReading(makeReading({ ts: old }));
  await repo.insertReading(makeReading({ ts: fresh }));
  await repo.purgeOlderThan(1);
  expect(db.prepare('SELECT received_at FROM sensor_messages').all()).toEqual([{ received_at: fresh }]);
  expect(db.prepare('SELECT count(*) AS n FROM sensor_readings').get()?.n).toBe(4);
  expect(await repo.pendingOutbox(10)).toHaveLength(2);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('commits telemetry and delivery together, retains failed sends and respects partial acknowledgements', async () => {
  const sample = makeReading();
  const message_id = randomUUID();
  db.exec("CREATE TRIGGER reject BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'full'); END");
  await expect(repo.insertReading(sample, { message_id })).rejects.toThrow('full');
  expect(await repo.latestReading()).toBeNull();
  db.exec('DROP TRIGGER reject');
  await repo.insertReading(sample, { message_id });
  await repo.insertReading(sample, { message_id });
  await repo.insertReading(sample);
  const batch = await repo.pendingOutbox(10);
  expect(batch).toHaveLength(2);
  expect(await repo.readings({})).toHaveLength(2);
  await expect(
    pumpOutbox({
      repo,
      gateway: {
        push: async () => {
          throw Error('offline');
        },
      },
    }),
  ).rejects.toThrow('offline');
  expect(await repo.pendingOutbox(10)).toEqual(batch);
  await pumpOutbox({ repo, gateway: { push: async () => ({ sentIds: [batch[0]!.id, 999999] }) } });
  expect(await repo.pendingOutbox(10)).toEqual(batch.slice(1));
  await new SqliteRepo(db).insertReading(sample);
  expect(await repo.pendingOutbox(10)).toHaveLength(1);
});

it('uses the acknowledged state and links session duration to the initiating command', async () => {
  const cmd = makeCommand({ type: 'pump_on', state: 'sent', max_s: 27, attempts: 1 });
  await repo.upsertCommand(cmd);
  await repo.upsertCommand({ ...cmd, state: 'acked', ack_ts: cmd.ts }, 'on');
  const event = {
    ts_start: cmd.ts,
    ts_end: null,
    trigger: 'manual',
    reason: 'test',
    result: 'running',
  } as const;
  const id = await repo.insertEvent(event, cmd.id);
  expect(await repo.insertEvent(event, cmd.id)).toBe(id);
  expect(db.prepare('SELECT session_id,planned_duration_sec FROM irrigation_sessions').get()).toEqual({
    session_id: id,
    planned_duration_sec: 27,
  });
  await repo.updateEvent(id, { ts_end: cmd.ts, result: 'stopped' });
  expect((await repo.pendingOutbox(10)).map((r) => r.kind)).toEqual(['v1.irrigation', 'v1.irrigation']);
  await repo.upsertCommand(
    { ...cmd, id: randomUUID(), type: 'pump_query', state: 'acked', ack_ts: cmd.ts },
    'off',
  );
  expect(db.prepare('SELECT desired_state, reported_state FROM actuator_state_current').get()).toEqual({
    desired_state: 'on',
    reported_state: 'off',
  });
});

it('requires an origin and separate Edge identity for opt-in cloud sync', () => {
  const cfg = {
    NODE_ENV: 'development',
    CLOUD_ENABLED: 'true',
    CLOUD_EDGE_ID: 'a',
    CLOUD_TOKEN: randomUUID(),
  };
  expect(() => loadConfig({ ...cfg, CLOUD_URL: 'http://outside.example' })).toThrow(/CLOUD_URL/);
  expect(() => loadConfig({ ...cfg, CLOUD_URL: 'http://127.0.0.1:19090' })).not.toThrow();
});

it('bounds telemetry backlog without deleting pending pump events or local readings', async () => {
  await repo.insertReading(makeReading());
  await repo.insertEvent({
    ts_start: new Date().toISOString(),
    ts_end: null,
    result: 'running',
    reason: 'test',
    trigger: 'auto',
  });
  db.exec("UPDATE outbox SET ts='2020-01-01T00:00:00.000Z'");
  expect(repo.pruneCloudQueue()).toBe(1);
  expect((await repo.pendingOutbox(10)).map((row) => row.kind)).toEqual(['v1.irrigation']);
  expect(await repo.latestReading()).not.toBeNull();
});

it('enqueues distinct alarm transitions even when an alarm clears between two cloud pushes', async () => {
  const alarm = {
    code: 'sensor_stale',
    since: new Date().toISOString(),
    severity: 'warn',
    message: 'Sensor late',
  } as const;
  await repo.saveAlarm(alarm);
  await repo.saveAlarm(alarm);
  await repo.saveAlarm({ code: alarm.code, cleared: true });
  const rows = await repo.pendingOutbox(10);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ kind: 'v1.alarm', payload: { data: { ...alarm, cleared_at: null } } });
  expect(rows[1]).toMatchObject({
    kind: 'v1.alarm',
    payload: { data: { cleared_at: expect.any(String) } },
  });
});
