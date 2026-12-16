import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { expect, it } from 'vitest';
import { createAuthStore } from '../../../src/modules/accounts/repositories/account.repository.js';
import { importPostgres } from '../../../src/infrastructure/database/import-postgres.js';
import { openSqlite } from '../../../src/infrastructure/database/sqlite.js';
import { SqliteRepo } from '../../../src/infrastructure/database/sqlite-repo.js';

const url = process.env.DATABASE_URL_TEST;

it.skipIf(!url)('copies legacy PostgreSQL data atomically without carrying over sessions', async () => {
  const schema = `gh_import_${randomUUID().replaceAll('-', '')}`;
  const pgUrl = new URL(url!);
  pgUrl.searchParams.set('options', `-c search_path=${schema}`);
  const source = new pg.Client({ connectionString: pgUrl.href });
  const directory = mkdtempSync(join(tmpdir(), 'edge-legacy-import-'));
  const target = join(directory, 'test.sqlite');
  await source.connect();
  try {
    await source.query(`CREATE SCHEMA "${schema}"`);
    await expect(importPostgres(pgUrl.href, target)).rejects.toThrow('required readings table');
    expect(existsSync(target)).toBe(false);

    for (const name of ['001_init.sql', '002_irrigation_weather.sql', '003_auth.sql']) {
      await source.query(readFileSync(new URL(`../../../src/infrastructure/database/migrations/${name}`, import.meta.url), 'utf8'));
    }
    const userId = randomUUID();
    const commandId = randomUUID();
    const ts = '2026-07-01T12:00:00.123Z';
    await source.query(
      'INSERT INTO readings (id,node_id,ts,t,rh,light_raw,soil_raw,soil_pct,light_pct) VALUES (23,$1,$2,22,55,100,2000,50,25)',
      ['test-sensor', ts],
    );
    await source.query("INSERT INTO settings (key,value) VALUES ('auto_enabled','false')");
    await source.query(
      "INSERT INTO irrigation_events (id,ts_start,ts_end,trigger,reason,result) VALUES (11,$1,$2,'manual','test run','completed')",
      [ts, '2026-07-01T12:00:05.123Z'],
    );
    await source.query(
      "INSERT INTO commands (id,ts,type,state,expires_at) VALUES ($1,$2,'pump_off','acked',$2)",
      [commandId, ts],
    );
    await source.query(
      "INSERT INTO alarms (code,since,message,severity,active) VALUES ('sensor_stale',$1,'sensor stale','warn',true)",
      [ts],
    );
    await source.query("INSERT INTO outbox (id,ts,kind,payload) VALUES (35,$1,'test','{\"enabled\":true}')", [ts]);
    await source.query("INSERT INTO weather_forecasts (fetched_at,rain_samples) VALUES ($1,'[{\"rain_mm\":3}]')", [ts]);
    await source.query(
      "INSERT INTO auth_users (id,username,role,password_hash,must_change_password) VALUES ($1,'legacyadmin','admin','test-hash',false)",
      [userId],
    );
    await source.query("INSERT INTO auth_sessions (token_hash,user_id,expires_at) VALUES ('old-session',$1,now() + interval '1 hour')", [userId]);

    const counts = await importPostgres(pgUrl.href, target);
    expect(counts).toMatchObject({ readings: 1, commands: 1, auth_users: 1, weather_forecasts: 1 });
    await expect(importPostgres(pgUrl.href, target)).rejects.toThrow('already exists');
    expect((await source.query('SELECT COUNT(*) AS count FROM auth_sessions')).rows[0]?.count).toBe('1');

    const db = openSqlite(target);
    try {
      const repo = new SqliteRepo(db);
      const auth = createAuthStore(db);
      expect(await repo.latestReading()).toMatchObject({ id: 23, node_id: 'test-sensor', ts });
      expect((await repo.getSettings()).auto_enabled).toBe(false);
      expect(await repo.closedRuntimeSecondsSince(ts)).toBe(5);
      expect(await repo.getCommand(commandId)).toMatchObject({ id: commandId, state: 'acked' });
      expect(await repo.activeAlarms()).toMatchObject([{ code: 'sensor_stale', since: ts }]);
      expect(await repo.pendingOutbox(1)).toMatchObject([{ id: 35, payload: { enabled: true } }]);
      expect(JSON.parse(db.prepare('SELECT rain_samples FROM weather_forecasts').get()?.rain_samples as string))
        .toEqual([{ rain_mm: 3 }]);
      expect(await auth.findCredentials('legacyadmin')).toMatchObject({
        user: { id: userId, role: 'admin', must_change_password: false },
        passwordHash: 'test-hash',
      });
      expect(db.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get()?.count).toBe(0);
      expect(db.prepare("INSERT INTO outbox (kind, payload) VALUES ('test', '{}')").run().lastInsertRowid).toBe(36);
    } finally {
      db.close();
    }
  } finally {
    await source.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await source.end();
    rmSync(directory, { recursive: true, force: true });
  }
});
