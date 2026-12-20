import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { openSqlite, migrateSqlite } from '../../../src/infrastructure/database/sqlite.js';
import { SqliteRepo } from '../../../src/infrastructure/database/sqlite-repo.js';
import { createBus } from '../../../src/infrastructure/event-bus.js';
import { createCoapIngestServer } from '../../../src/modules/sensors/routes/sensor-coap.routes.js';
import { readingSchema } from '../../../src/contracts/runtime-telemetry.js';
import { coapRequest, freeUdpPort, HOST, silent } from '../../harness/rig.js';

it('persists partial CoAP reports without inventing measurements or accepting empty reports', async () => {
  const db = openSqlite(':memory:');
  const repo = new SqliteRepo(db);
  const bus = createBus();
  const readings: unknown[] = [];
  bus.on('reading', r => readings.push(r));
  const server = createCoapIngestServer({ repo, bus, log: silent, getSettings: () => repo.getSettings() });
  try {
    migrateSqlite(db);
    const port = await freeUdpPort();
    await server.listen(port, HOST);
    const post = (body: string) => coapRequest(port, 'POST', '/sensor', body, 'application/json');
    const shtFailed = readFileSync(new URL('../../../../contracts/examples/sensor-read-failure.json', import.meta.url), 'utf8');
    expect((await post(shtFailed)).code).toBe('2.01');
    expect(await repo.latestReading(HOST)).toMatchObject({ t: null, rh: null, soil_raw: 1530, light_raw: 812 });
    expect((await post('{"id":"air","t":0,"rh":45,"light":null,"soil":null}')).code).toBe('2.01');
    expect(await repo.latestReading('air')).toMatchObject({ t: 0, rh: 45, soil_pct: null, light_pct: null });
    expect((await post('{"t":null,"rh":null,"light":null,"soil":null}')).code).toBe('4.00');
    expect(readings).toHaveLength(2);
    for (const r of readings) expect(readingSchema.safeParse(r).success).toBe(true);
    expect(await repo.readings({})).toHaveLength(2);
    expect(db.prepare('SELECT raw_payload FROM sensor_messages').all().map(r => JSON.parse(String(r.raw_payload))))
      .toContainEqual(JSON.parse(shtFailed));
    expect(db.prepare(`SELECT st.code, r.value FROM sensor_readings r
      JOIN sensors s USING(sensor_id) JOIN sensor_types st USING(sensor_type_id) ORDER BY st.code`).all())
      .toEqual([
        { code: 'air_humidity', value: 45 }, { code: 'air_temperature', value: 0 },
        { code: 'light', value: expect.closeTo(19.83) }, { code: 'soil_moisture', value: expect.closeTo(81.67) },
      ]);
  } finally {
    await server.close();
    db.close();
  }
});

it('upgrades an existing readings table without losing data or reusing purged IDs', () => {
  const db = openSqlite(':memory:');
  try {
    const migration = (name: string) => readFileSync(
      new URL('../../../src/infrastructure/database/sqlite-migrations/' + name, import.meta.url), 'utf8');
    db.exec(migration('001_init.sql'));
    db.exec(`INSERT INTO readings VALUES (3, 'prior', '2026-01-01', 25, 77, 0, 2100, 50, 0);
      INSERT INTO readings VALUES (12, 'old', '2025-01-01', 24, 71, 0, 3000, 0, 0);
      DELETE FROM readings WHERE id = 12;`);
    const before = db.prepare('SELECT * FROM readings').all();
    db.exec(migration('003_partial_readings.sql'));
    expect(db.prepare('SELECT * FROM readings').all()).toEqual(before);
    expect(db.prepare(`INSERT INTO readings(node_id,ts,t,rh) VALUES ('air','2026-02-01',22,55)`)
      .run().lastInsertRowid).toBe(13);
  } finally {
    db.close();
  }
});
