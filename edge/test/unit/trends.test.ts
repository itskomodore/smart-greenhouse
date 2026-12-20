import { expect, it } from 'vitest';
import { migrateSqlite, openSqlite } from '../../src/infrastructure/database/sqlite.js';
import { trends } from '../../src/infrastructure/database/trends.js';
import { SqliteRepo } from '../../src/infrastructure/database/sqlite-repo.js';

it('keeps the beginning of a full week beyond 5000 samples and groups shared pump starts', async () => {
  const db = openSqlite(':memory:');
  try {
    migrateSqlite(db);
    const end = Date.parse('2026-12-08T00:00:00.000Z');
    const at = (minutes: number) => new Date(end - minutes * 60000).toISOString();
    const insert = db.prepare('INSERT INTO readings(node_id,ts,t,rh) VALUES(?,?,?,?)');
    for (let i = 1; i <= 10080; i++) insert.run('a', at(i), 24, 60);
    insert.run('b', at(20), 90, 10);
    const repo = new SqliteRepo(db);
    await repo.insertEvent({
      ts_start: at(50),
      ts_end: at(49),
      trigger: 'manual',
      reason: 'operator',
      result: 'stopped',
    });
    const period = trends(db, 'a', 168, end);
    expect(period.readings[0]?.ts).toBe(at(10080));
    expect(period.readings.length).toBeLessThanOrEqual(361);
    expect(period.readings.every((r) => r.t === 24 && r.soil_pct === null)).toBe(true);
    expect(period.runs).toEqual([{ ts: at(50), n: 1 }]);
    expect(trends(db, 'a', 6, end).readings[0]?.ts).toBe(at(360));
  } finally {
    db.close();
  }
});
