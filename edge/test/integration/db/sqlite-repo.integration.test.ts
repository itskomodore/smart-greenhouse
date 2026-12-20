import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openSqlite, migrateSqlite, sqliteTransaction } from '../../../src/infrastructure/database/sqlite.js';
import { createLogger } from '../../../src/infrastructure/logger.js';
import { SETTINGS_DEFAULTS, type Command, type Reading } from '../../../src/types.js';
import { SqliteRepo } from '../../../src/infrastructure/database/sqlite-repo.js';
import { runRetention } from '../../../src/infrastructure/database/retention.js';

function reading(node: string, iso: string, soil = 2000): Reading {
  return { node_id: node, ts: iso, t: 21.5, rh: 55, light_raw: 800, soil_raw: soil, soil_pct: 42, light_pct: 19.5 };
}

describe('SqliteRepo (integration)', () => {
  let db: DatabaseSync;
  let repo: SqliteRepo;
  const silent = createLogger('test', 'silent');

  beforeAll(() => {
    db = openSqlite(':memory:');
    expect(migrateSqlite(db)).toEqual([
      '001_init.sql', '002_normalized_device_model.sql', '002_plant_profile.sql', '003_partial_readings.sql',
      '004_garden.sql', '005_legacy_history.sql',
    ]);
    repo = new SqliteRepo(db, { settingsDefaults: { ...SETTINGS_DEFAULTS, soil_dry_raw: 3100 } });
  });

  afterAll(() => db.close());

  it('migrate is idempotent', () => {
    expect(migrateSqlite(db)).toEqual([]);
  });

  it('database defaults use canonical timestamps and integer booleans', () => {
    db.prepare("INSERT INTO auth_users (id,username,role,password_hash) VALUES ('id','user','admin','hash')").run();
    expect(db.prepare("SELECT disabled,must_change_password FROM auth_users WHERE id='id'").get()).toMatchObject({ disabled: 0, must_change_password: 1 });
    db.prepare("INSERT INTO outbox (kind,payload) VALUES ('default-test','{}')").run();
    expect(db.prepare("SELECT ts FROM outbox WHERE kind='default-test'").get()?.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    db.prepare("DELETE FROM outbox WHERE kind='default-test'").run();
  });

  it('creates private database files and fails fast when another writer holds a lock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenhouse-sqlite-'));
    let first: DatabaseSync | undefined;
    let second: DatabaseSync | undefined;
    try {
      const path = join(dir, 'nested', 'data.sqlite');
      first = openSqlite(path);
      // Windows does not expose POSIX file permission bits through stat().
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
      migrateSqlite(first);
      second = openSqlite(path);
      first.exec('BEGIN IMMEDIATE');
      expect(() => second!.exec('BEGIN IMMEDIATE')).toThrow();
      first.exec('ROLLBACK');
    } finally {
      second?.close();
      first?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls back failed transactions and never reuses generated IDs', () => {
    expect(() => sqliteTransaction(db, () => {
      db.prepare("INSERT INTO outbox (kind,payload) VALUES ('rollback','{}')").run();
      throw new Error('abort');
    })).toThrow('abort');
    expect(db.prepare("SELECT * FROM outbox WHERE kind='rollback'").get()).toBeUndefined();
    const first = Number(db.prepare("INSERT INTO outbox (kind,payload) VALUES ('sequence','{}')").run().lastInsertRowid);
    db.prepare('DELETE FROM outbox WHERE id=?').run(first);
    const next = Number(db.prepare("INSERT INTO outbox (kind,payload) VALUES ('sequence','{}')").run().lastInsertRowid);
    expect(next).toBeGreaterThan(first);
    db.prepare("DELETE FROM outbox WHERE kind='sequence'").run();
  });

  it('ping is true', async () => {
    expect(await repo.ping()).toBe(true);
  });

  it('readings: insert, latest, range (ascending), node filter, last seen', async () => {
    await repo.insertReading(reading('node-a', '2026-01-01T00:00:00.000Z', 2000));
    await repo.insertReading(reading('node-a', '2026-01-01T00:01:00.000Z', 1900));
    await repo.insertReading(reading('node-b', '2026-01-01T00:02:00.000Z', 1800));

    const latest = await repo.latestReading();
    expect(latest?.node_id).toBe('node-b');
    expect(latest?.ts).toBe('2026-01-01T00:02:00.000Z');
    expect(typeof latest?.id).toBe('number');

    const aOnly = await repo.latestReading('node-a');
    expect(aOnly?.ts).toBe('2026-01-01T00:01:00.000Z');

    const range = await repo.readings({ from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:01:00.000Z' });
    expect(range.map((r) => r.ts)).toEqual(['2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z']);

    const limited = await repo.readings({ limit: 1, node_id: 'node-a' });
    expect(limited).toHaveLength(1);
    expect(limited[0]?.ts).toBe('2026-01-01T00:01:00.000Z');

    const seen = await repo.nodeLastSeen();
    expect(seen).toEqual({ 'node-a': '2026-01-01T00:01:00.000Z', 'node-b': '2026-01-01T00:02:00.000Z' });
  });

  it('settings: defaults from boot config, DB rows override, unknown keys ignored', async () => {
    const before = await repo.getSettings();
    expect(before.soil_dry_raw).toBe(3100);
    expect(before.low_threshold).toBe(SETTINGS_DEFAULTS.low_threshold);

    const after = await repo.putSettings({ low_threshold: 25, auto_enabled: false });
    expect(after.low_threshold).toBe(25);
    expect(after.auto_enabled).toBe(false);
    expect(after.high_threshold).toBe(SETTINGS_DEFAULTS.high_threshold);
    expect((await repo.getSettings()).low_threshold).toBe(25);
  });

  it('commands: upsert is idempotent by id, open list, get', async () => {
    const id = randomUUID();
    const c: Command = {
      id, ts: '2026-01-01T00:00:00.000Z', type: 'pump_on', state: 'pending',
      expires_at: '2026-01-01T00:00:30.000Z', ack_ts: null, max_s: 60, attempts: 0,
      trigger: 'auto', reason: 'soil low', last_error: null,
    };
    await repo.upsertCommand(c);
    await repo.upsertCommand({ ...c, state: 'acked', attempts: 1, ack_ts: '2026-01-01T00:00:01.000Z' });
    await repo.upsertCommand({ ...c, state: 'acked', attempts: 1, ack_ts: '2026-01-01T00:00:01.000Z' });

    const got = await repo.getCommand(id);
    expect(got).toMatchObject({ id, state: 'acked', attempts: 1, max_s: 60, ack_ts: '2026-01-01T00:00:01.000Z' });
    expect((await repo.openCommands()).some((x) => x.id === id)).toBe(false);
    expect(await repo.getCommand(randomUUID())).toBeNull();
  });

  it('irrigation events: insert, open, update, recent, runtime', async () => {
    const start = '2026-02-01T10:00:00.000Z';
    const id = await repo.insertEvent({ ts_start: start, ts_end: null, trigger: 'auto', reason: 'dry', result: 'running' });
    expect((await repo.openEvent())?.id).toBe(id);

    await repo.updateEvent(id, { ts_end: '2026-02-01T10:00:30.000Z', result: 'completed' });
    expect(await repo.openEvent()).toBeNull();

    const recent = await repo.recentEvents(10);
    expect(recent[0]).toMatchObject({ id, result: 'completed', ts_end: '2026-02-01T10:00:30.000Z' });

    expect(await repo.runtimeSecondsSince('2026-02-01T00:00:00.000Z')).toBeCloseTo(30, 3);
    expect(await repo.runtimeSecondsSince('2026-02-01T10:00:20.000Z')).toBeCloseTo(10, 3);
    expect(await repo.runtimeSecondsSince('2026-02-02T00:00:00.000Z')).toBe(0);
  });

  it('closed runtime excludes running events; lastEventEnd is max closed ts_end', async () => {
    // 1 closed event from earlier test (10:00:00 -> 10:00:30) + a closed one of 60 s on 2026-02-03
    await repo.insertEvent({ ts_start: '2026-02-03T00:00:00.000Z', ts_end: '2026-02-03T00:01:00.000Z', trigger: 'manual', reason: 'op', result: 'completed' });
    // a running event (must not count as closed)
    await repo.insertEvent({ ts_start: '2026-02-04T00:00:00.000Z', ts_end: null, trigger: 'auto', reason: 'dry', result: 'running' });

    expect(await repo.closedRuntimeSecondsSince('2026-02-01T00:00:00.000Z')).toBeCloseTo(90, 3);
    expect(await repo.closedRuntimeSecondsSince('2026-02-03T00:00:30.000Z')).toBeCloseTo(30, 3);
    expect(await repo.closedRuntimeSecondsSince('2026-02-05T00:00:00.000Z')).toBe(0);
    expect(await repo.lastEventEnd()).toBe('2026-02-03T00:01:00.000Z');

    // running event closes: now counts as closed
    const running = await repo.openEvent();
    await repo.updateEvent(running!.id, { ts_end: '2026-02-04T00:00:10.000Z', result: 'completed' });
    expect(await repo.lastEventEnd()).toBe('2026-02-04T00:00:10.000Z');
  });

  it('alarms: raise, re-raise keeps since, clear, active list', async () => {
    await repo.saveAlarm({ code: 'db_down', since: '2026-03-01T00:00:00.000Z', message: 'x', severity: 'critical' });
    await repo.saveAlarm({ code: 'db_down', since: '2026-03-01T00:05:00.000Z', message: 'y', severity: 'critical' });
    let active = await repo.activeAlarms();
    expect(active).toEqual([{ code: 'db_down', since: '2026-03-01T00:00:00.000Z', message: 'y', severity: 'critical' }]);

    await repo.saveAlarm({ code: 'db_down', cleared: true });
    expect(await repo.activeAlarms()).toEqual([]);

    await repo.saveAlarm({ code: 'db_down', since: '2026-03-02T00:00:00.000Z', message: 'z', severity: 'critical' });
    active = await repo.activeAlarms();
    expect(active.map((a) => a.since)).toEqual(['2026-03-02T00:00:00.000Z']);
  });

  it('outbox: enqueue, pending oldest first, mark sent', async () => {
    await repo.enqueueOutbox('reading', { a: 1 });
    await repo.enqueueOutbox('event', { b: 2 });
    const pending = await repo.pendingOutbox(10);
    expect(pending.map((r) => r.kind).slice(0, 2)).toEqual(['reading', 'event']);
    expect(pending[0]?.payload).toEqual({ a: 1 });

    await repo.markOutboxSent([pending[0]!.id]);
    const after = await repo.pendingOutbox(10);
    expect(after.some((r) => r.id === pending[0]!.id)).toBe(false);
    expect(after.some((r) => r.id === pending[1]!.id)).toBe(true);
  });

  it('retention: purges readings older than retention_days only', async () => {
    const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
    const fresh = new Date(Date.now() - 1 * 86_400_000).toISOString();
    await repo.insertReading(reading('node-r', old));
    await repo.insertReading(reading('node-r', fresh));

    const removed = await runRetention({ repo: { getSettings: async () => ({ ...SETTINGS_DEFAULTS, retention_days: 90 }), purgeOlderThan: (d) => repo.purgeOlderThan(d) }, log: silent });
    expect(removed).toBeGreaterThanOrEqual(1);
    const left = await repo.readings({ node_id: 'node-r' });
    expect(left.map((r) => r.ts)).toEqual([fresh]);
  });
});
