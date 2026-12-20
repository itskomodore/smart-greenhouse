import type { DatabaseSync } from 'node:sqlite';

// Aggregate the entire interval before limiting the number of plotted points.
export function trends(db: DatabaseSync, node: string, hours: number, end: number) {
  const from = new Date(end - hours * 3600000).toISOString();
  const to = new Date(end).toISOString();
  const bucket = hours * 10;
  const readings = db
    .prepare(
      `
    SELECT min(ts) ts, avg(t) t, avg(rh) rh, avg(soil_pct) soil_pct, avg(light_pct) light_pct
    FROM readings WHERE node_id=? AND ts BETWEEN ? AND ?
    GROUP BY unixepoch(ts)/CAST(? AS INTEGER) ORDER BY min(ts)
  `,
    )
    .all(node, from, to, bucket);
  const runs = db
    .prepare(
      `
    SELECT min(started_at) ts, count(*) n FROM irrigation_sessions
    WHERE started_at BETWEEN ? AND ?
    GROUP BY unixepoch(started_at)/CAST(? AS INTEGER) ORDER BY min(started_at)
  `,
    )
    .all(from, to, bucket);
  return { readings, runs, end };
}
