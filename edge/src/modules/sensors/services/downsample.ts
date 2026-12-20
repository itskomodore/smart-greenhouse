import type { Reading } from '../../../types.js';

/**
 * Time-bucket average so a long window fits in `limit` points. Rows are grouped per node first so
 * two sensors never average into each other; each node gets an equal share of the budget.
 * Input may be in any order; output is ascending by ts. Returns the input unchanged when it
 * already fits. Bucket output has no `id` (it is an aggregate, not a stored row).
 */
export function downsample(rows: readonly Reading[], limit: number): Reading[] {
  const budgetTotal = Math.max(1, Math.floor(limit));
  if (rows.length <= budgetTotal) return [...rows].sort(byTs);

  const groups = new Map<string, Reading[]>();
  for (const r of rows) {
    const g = groups.get(r.node_id);
    if (g) g.push(r);
    else groups.set(r.node_id, [r]);
  }
  const perNode = Math.max(1, Math.floor(budgetTotal / groups.size));

  const out: Reading[] = [];
  for (const g of groups.values()) {
    g.sort(byTs);
    if (g.length <= perNode) out.push(...g);
    else out.push(...bucketAverage(g, perNode));
  }
  return out.sort(byTs);
}

function byTs(a: Reading, b: Reading): number {
  return Date.parse(a.ts) - Date.parse(b.ts);
}

type Metric = 't' | 'rh' | 'light_raw' | 'soil_raw' | 'soil_pct' | 'light_pct';

function mean(rows: Reading[], key: Metric, digits = 2): number | null {
  let sum = 0;
  let count = 0;
  for (const row of rows) {
    const value = row[key];
    if (value === null) continue;
    sum += value;
    count++;
  }
  return count ? round(sum / count, digits) : null;
}

/** Each metric uses its own sample count so a failed sensor leaves a gap. */
function bucketAverage(g: readonly Reading[], buckets: number): Reading[] {
  const first = Date.parse(g[0]!.ts);
  const span = Date.parse(g[g.length - 1]!.ts) - first;
  const groups = new Map<number, Reading[]>();
  for (const row of g) {
    const t = Date.parse(row.ts);
    const idx = span === 0 ? 0 : Math.min(buckets - 1, Math.floor(((t - first) / span) * buckets));
    const group = groups.get(idx);
    if (group) group.push(row);
    else groups.set(idx, [row]);
  }
  return Array.from(groups.values(), rows => ({
    node_id: rows[0]!.node_id,
    ts: new Date(rows.reduce((sum, row) => sum + Date.parse(row.ts), 0) / rows.length).toISOString(),
    t: mean(rows, 't'),
    rh: mean(rows, 'rh'),
    light_raw: mean(rows, 'light_raw', 0),
    soil_raw: mean(rows, 'soil_raw', 0),
    soil_pct: mean(rows, 'soil_pct'),
    light_pct: mean(rows, 'light_pct'),
  }));
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
