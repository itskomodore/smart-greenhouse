import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function openCloud(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000;');
  if (db.prepare('PRAGMA user_version').get().user_version > 2)
    throw new Error('Newer cloud schema required');
  db.exec('BEGIN IMMEDIATE;' + readFileSync(new URL('./schema.sql', import.meta.url), 'utf8') + 'COMMIT;');

  const upsert = db.prepare(`INSERT INTO edges VALUES (?,?,?)
    ON CONFLICT(edge_id) DO UPDATE SET last_sync=excluded.last_sync,status=excluded.status`);
  const claim = db.prepare('INSERT INTO receipts VALUES (?,?,?) ON CONFLICT DO NOTHING');
  const sample =
    db.prepare(`INSERT INTO samples(edge_id,event_id,node_id,ts,t,rh,soil_pct,light_pct,soil_raw,light_raw)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  const latest = db.prepare(`INSERT INTO nodes VALUES (?,?,?)
    ON CONFLICT(edge_id,node_id) DO UPDATE SET latest_seq=excluded.latest_seq
    WHERE (SELECT ts FROM samples WHERE seq=nodes.latest_seq)<=?`);
  const session = db.prepare(`INSERT INTO watering VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(edge_id,session_id,ts_start) DO UPDATE SET
      ts_end=excluded.ts_end,result=excluded.result,reason=excluded.reason
    WHERE watering.result='running' OR excluded.ts_end>watering.ts_end`);
  const alarm = db.prepare(`INSERT INTO alarm_log VALUES(?,?,?,?,?,?)
    ON CONFLICT(edge_id,code,since) DO UPDATE SET
      cleared_at=excluded.cleared_at, message=excluded.message, severity=excluded.severity
    WHERE alarm_log.cleared_at IS NULL`);
  const alerts = db.prepare('SELECT * FROM alarm_log WHERE edge_id=? ORDER BY since DESC LIMIT 25');
  const nodes = db.prepare(`SELECT s.node_id,ts,t,rh,soil_pct,light_pct FROM nodes n
    JOIN samples s ON s.seq=n.latest_seq WHERE n.edge_id=? ORDER BY n.node_id`);
  const history = db.prepare(`SELECT ts_start,ts_end,trigger_type,result,reason FROM watering
    WHERE edge_id=? ORDER BY ts_start DESC LIMIT 25`);
  const series = db.prepare(`SELECT min(ts) AS ts, round(avg(soil_pct),2) AS soil_pct,
    round(avg(t),2) AS t, round(avg(rh),2) AS rh, round(avg(light_pct),2) AS light_pct
    FROM samples WHERE edge_id=? AND node_id=? AND ts BETWEEN ? AND ?
    GROUP BY unixepoch(ts)/CAST(? AS INTEGER) ORDER BY ts`);

  const markers = db.prepare(`SELECT min(ts_start) ts, count(*) n FROM watering
    WHERE edge_id=? AND ts_start BETWEEN ? AND ?
    GROUP BY unixepoch(ts_start)/CAST(? AS INTEGER) ORDER BY min(ts_start)`);
  const compare = db.prepare(`
    WITH means AS (
      SELECT edge_id,count(*) samples,avg(t) t,avg(rh) rh,avg(soil_pct) soil_pct,avg(light_pct) light_pct
      FROM samples WHERE ts BETWEEN ? AND ? GROUP BY edge_id
    )
    SELECT e.edge_id, coalesce(samples,0) samples,t,rh,soil_pct,light_pct,
      (SELECT count(*) FROM watering w WHERE w.edge_id=e.edge_id AND ts_start BETWEEN ? AND ?) runs,
      (SELECT count(*) FROM alarm_log a WHERE a.edge_id=e.edge_id AND since BETWEEN ? AND ?) alerts
    FROM edges e LEFT JOIN means USING(edge_id) ORDER BY e.edge_id`);

  function ingest({ edge_id: edge, events, status }) {
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      upsert.run(edge, now, JSON.stringify(status));
      for (const {
        kind,
        payload: { event_id: id, data: r },
      } of events) {
        if (!claim.run(edge, id, now).changes) continue;
        if (kind === 'v1.reading') {
          const result = sample.run(
            edge,
            id,
            r.node_id,
            r.ts,
            r.t,
            r.rh,
            r.soil_pct,
            r.light_pct,
            r.soil_raw,
            r.light_raw,
          );
          latest.run(edge, r.node_id, result.lastInsertRowid, r.ts);
        } else if (kind === 'v1.alarm') {
          alarm.run(edge, r.code, r.since, r.message, r.severity, r.cleared_at);
        } else {
          session.run(edge, r.id, r.ts_start, r.ts_end, r.trigger, r.result, r.reason);
        }
      }
      db.exec('COMMIT');
      return { accepted: events.map((e) => e.payload.event_id) };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    ingest,
    analytics(hours) {
      const end = Date.now();
      const range = [new Date(end - hours * 3600000).toISOString(), new Date(end).toISOString()];
      return compare.all(...range, ...range, ...range);
    },
    overview() {
      return db
        .prepare('SELECT * FROM edges ORDER BY edge_id')
        .all()
        .map((e) => ({
          ...e,
          status: JSON.parse(e.status),
          nodes: nodes.all(e.edge_id),
        }));
    },
    detail(edge, node, hours) {
      const end = Date.now();
      const from = new Date(end - hours * 3600000).toISOString();
      const readings = node ? series.all(edge, node, from, new Date(end).toISOString(), hours * 10) : [];
      const runs = markers.all(edge, from, new Date(end).toISOString(), hours * 10);
      return { readings, runs, end, watering: history.all(edge), alerts: alerts.all(edge) };
    },
    close: () => db.close(),
  };
}
