import type { Reading } from '../../../types.js';

export function newestReading(a: Reading | null, b: Reading | null): Reading | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b.ts) > Date.parse(a.ts) ? b : a;
}

export function mergeLastSeen(db: Record<string, string>, mem: Iterable<[string, string]>): Record<string, string> {
  const out: Record<string, string> = { ...db };
  for (const [id, ts] of mem) {
    const prev = out[id];
    if (prev === undefined || Date.parse(ts) > Date.parse(prev)) out[id] = ts;
  }
  return out;
}

