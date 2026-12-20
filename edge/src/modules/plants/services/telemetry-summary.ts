import type { IrrigationEvent, Reading } from '../../../types.js';

export interface MetricStats {
  min: number;
  avg: number;
  max: number;
  count: number;
}

export interface TelemetrySummary {
  window_days: number;
  sample_count: number;
  span_hours: number;
  latest_age_s: number | null;
  nodes: string[];
  stats: {
    soil_pct: MetricStats | null;
    t: MetricStats | null;
    rh: MetricStats | null;
    light_pct: MetricStats | null;
    vpd_kpa_avg: number | null;
  };
  watering: {
    total_runs: number;
    auto_runs: number;
    manual_runs: number;
    failed_or_aborted_runs: number;
    total_runtime_s: number;
    avg_run_s: number | null;
    max_run_s: number | null;
    runs_per_day: number;
    median_interval_s: number | null;
  };
  soil_dynamics: {
    runs_with_rebound: number;
    runs_without_response: number;
    rebound_pct_avg: number | null;
    rebound_per_10s_avg: number | null;
    dry_down_pct_per_hour: number | null;
  };
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const REBOUND_WINDOW_MS = 30 * 60_000;
const MAX_SEGMENT_GAP_MS = 6 * HOUR_MS;

function round(n: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function summarizeValues(values: number[]): MetricStats | null {
  if (!values.length) return null;
  let min = values[0]!;
  let max = values[0]!;
  let sum = 0;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return {
    min: round(min, 1),
    avg: round(sum / values.length, 1),
    max: round(max, 1),
    count: values.length,
  };
}

function average(values: number[]): number | null {
  if (!values.length) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function computeVpdKpa(t: number, rh: number): number {
  const svp = 0.6108 * Math.exp((17.27 * t) / (t + 237.3));
  return svp * (1 - rh / 100);
}

interface ParsedReading {
  ts: number;
  node_id: string;
  soil_pct: number | null;
  t: number | null;
  rh: number | null;
  light_pct: number | null;
}

interface ParsedEvent {
  start: number;
  end: number | null;
  trigger: IrrigationEvent['trigger'];
  result: IrrigationEvent['result'];
}

export function summarizeTelemetry(
  readings: Reading[],
  events: IrrigationEvent[],
  nowMs: number,
  windowDays = 7,
): TelemetrySummary {
  const windowStart = nowMs - windowDays * DAY_MS;

  const filteredReadings: ParsedReading[] = [];
  for (const r of readings) {
    const ts = Date.parse(r.ts);
    if (!Number.isFinite(ts) || ts < windowStart || ts > nowMs) continue;
    filteredReadings.push({
      ts,
      node_id: r.node_id,
      soil_pct: r.soil_pct !== null && Number.isFinite(r.soil_pct) ? r.soil_pct : null,
      t: r.t !== null && Number.isFinite(r.t) ? r.t : null,
      rh: r.rh !== null && Number.isFinite(r.rh) ? r.rh : null,
      light_pct: r.light_pct !== null && Number.isFinite(r.light_pct) ? r.light_pct : null,
    });
  }
  filteredReadings.sort((a, b) => a.ts - b.ts);

  const filteredEvents: ParsedEvent[] = [];
  for (const e of events) {
    const start = Date.parse(e.ts_start);
    if (!Number.isFinite(start) || start < windowStart || start > nowMs) continue;
    const endParsed = e.ts_end !== null ? Date.parse(e.ts_end) : NaN;
    const end = Number.isFinite(endParsed) ? endParsed : null;
    filteredEvents.push({ start, end, trigger: e.trigger, result: e.result });
  }
  filteredEvents.sort((a, b) => a.start - b.start);

  const sampleCount = filteredReadings.length;
  const firstTs = sampleCount >= 1 ? filteredReadings[0]!.ts : null;
  const lastTs = sampleCount >= 1 ? filteredReadings[sampleCount - 1]!.ts : null;
  const spanHours = sampleCount >= 2 && firstTs !== null && lastTs !== null
    ? round((lastTs - firstTs) / HOUR_MS, 1)
    : 0;
  const latestAgeS = lastTs !== null ? Math.max(0, Math.round((nowMs - lastTs) / 1000)) : null;

  const nodes = [...new Set(filteredReadings.map((r) => r.node_id))].sort();

  const soilValues: number[] = [];
  const tValues: number[] = [];
  const rhValues: number[] = [];
  const lightValues: number[] = [];
  const vpdValues: number[] = [];
  for (const r of filteredReadings) {
    if (r.soil_pct !== null) soilValues.push(r.soil_pct);
    if (r.t !== null) tValues.push(r.t);
    if (r.rh !== null) rhValues.push(r.rh);
    if (r.light_pct !== null) lightValues.push(r.light_pct);
    if (r.t !== null && r.rh !== null) vpdValues.push(computeVpdKpa(r.t, r.rh));
  }
  const vpdAvg = average(vpdValues);

  let autoRuns = 0;
  let manualRuns = 0;
  let failedOrAbortedRuns = 0;
  const durations: number[] = [];
  const closedEvents: { start: number; end: number }[] = [];

  for (const e of filteredEvents) {
    if (e.trigger === 'auto') autoRuns++;
    else manualRuns++;
    if (e.result === 'failed' || e.result === 'aborted') failedOrAbortedRuns++;
    if (e.end !== null && e.end >= e.start) {
      durations.push((e.end - e.start) / 1000);
      closedEvents.push({ start: e.start, end: e.end });
    }
  }

  const totalRuntimeS = Math.round(durations.reduce((acc, d) => acc + d, 0));
  const avgRunS = average(durations);
  const maxRunS = durations.length ? Math.round(Math.max(...durations)) : null;
  const effectiveDays = spanHours < 24 ? windowDays : Math.max(1, spanHours / 24);
  const runsPerDay = round(filteredEvents.length / effectiveDays, 2);

  const gaps: number[] = [];
  for (let i = 1; i < closedEvents.length; i++) {
    const gapS = (closedEvents[i]!.start - closedEvents[i - 1]!.end) / 1000;
    if (gapS > 0) gaps.push(gapS);
  }
  const medianGap = median(gaps);
  const medianIntervalS = medianGap !== null ? Math.round(medianGap) : null;

  const soilReadings = filteredReadings.filter((r): r is ParsedReading & { soil_pct: number } => r.soil_pct !== null);

  let runsWithRebound = 0;
  let runsWithoutResponse = 0;
  const reboundDeltas: number[] = [];
  const reboundRates: number[] = [];

  for (const e of filteredEvents) {
    if ((e.result !== 'completed' && e.result !== 'stopped') || e.end === null) continue;
    const durationS = (e.end - e.start) / 1000;
    if (durationS < 1) continue;

    let before: { ts: number; soil_pct: number } | null = null;
    let afterMax: number | null = null;
    const beforeMinTs = e.start - REBOUND_WINDOW_MS;
    const afterMaxTs = e.end + REBOUND_WINDOW_MS;

    for (const r of soilReadings) {
      if (r.ts >= beforeMinTs && r.ts <= e.start) {
        if (!before || r.ts >= before.ts) {
          before = { ts: r.ts, soil_pct: r.soil_pct };
        }
      }
      if (r.ts >= e.end && r.ts <= afterMaxTs) {
        if (afterMax === null || r.soil_pct > afterMax) {
          afterMax = r.soil_pct;
        }
      }
    }

    if (before && afterMax !== null) {
      const delta = afterMax - before.soil_pct;
      if (delta >= 1) runsWithRebound++;
      else runsWithoutResponse++;
      reboundDeltas.push(delta);
      reboundRates.push(delta / (durationS / 10));
    }
  }

  const reboundAvg = average(reboundDeltas);
  const reboundRateAvg = average(reboundRates);

  // Dry-down slope across contiguous segments not interrupted by irrigation or long gaps.
  let totalDrop = 0;
  let totalHours = 0;
  if (soilReadings.length >= 2) {
    let segStart = soilReadings[0]!;
    let prev = soilReadings[0]!;

    const flushSegment = (end: ParsedReading & { soil_pct: number }) => {
      const hours = (end.ts - segStart.ts) / HOUR_MS;
      if (end !== segStart && hours >= 1 && segStart.soil_pct > end.soil_pct) {
        totalDrop += segStart.soil_pct - end.soil_pct;
        totalHours += hours;
      }
    };

    for (let i = 1; i < soilReadings.length; i++) {
      const curr = soilReadings[i]!;
      const gapTooLong = curr.ts - prev.ts > MAX_SEGMENT_GAP_MS;
      const interruptedByEvent = filteredEvents.some((e) => {
        const eEnd = e.end ?? e.start;
        return e.start <= curr.ts && eEnd > prev.ts;
      });
      if (gapTooLong || interruptedByEvent) {
        flushSegment(prev);
        segStart = curr;
      }
      prev = curr;
    }
    flushSegment(prev);
  }

  const dryDownPctPerHour = totalHours > 0 ? round(totalDrop / totalHours, 2) : null;

  return {
    window_days: windowDays,
    sample_count: sampleCount,
    span_hours: spanHours,
    latest_age_s: latestAgeS,
    nodes,
    stats: {
      soil_pct: summarizeValues(soilValues),
      t: summarizeValues(tValues),
      rh: summarizeValues(rhValues),
      light_pct: summarizeValues(lightValues),
      vpd_kpa_avg: vpdAvg !== null ? round(vpdAvg, 2) : null,
    },
    watering: {
      total_runs: filteredEvents.length,
      auto_runs: autoRuns,
      manual_runs: manualRuns,
      failed_or_aborted_runs: failedOrAbortedRuns,
      total_runtime_s: totalRuntimeS,
      avg_run_s: avgRunS !== null ? round(avgRunS, 1) : null,
      max_run_s: maxRunS,
      runs_per_day: runsPerDay,
      median_interval_s: medianIntervalS,
    },
    soil_dynamics: {
      runs_with_rebound: runsWithRebound,
      runs_without_response: runsWithoutResponse,
      rebound_pct_avg: reboundAvg !== null ? round(reboundAvg, 1) : null,
      rebound_per_10s_avg: reboundRateAvg !== null ? round(reboundRateAvg, 2) : null,
      dry_down_pct_per_hour: dryDownPctPerHour,
    },
  };
}
