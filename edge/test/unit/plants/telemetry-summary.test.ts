import { describe, expect, it } from 'vitest';
import { summarizeTelemetry } from '../../../src/modules/plants/services/telemetry-summary.js';
import type { IrrigationEvent, Reading } from '../../../src/types.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const H = 3_600_000;
const D = 86_400_000;

function reading(offsetMs: number, over: Partial<Reading> = {}): Reading {
  return {
    node_id: 'node-1',
    ts: new Date(NOW + offsetMs).toISOString(),
    t: 22,
    rh: 55,
    light_raw: 1000,
    soil_raw: 2000,
    soil_pct: 40,
    light_pct: 50,
    ...over,
  };
}

function event(startOffsetMs: number, endOffsetMs: number | null, over: Partial<IrrigationEvent> = {}): IrrigationEvent {
  return {
    ts_start: new Date(NOW + startOffsetMs).toISOString(),
    ts_end: endOffsetMs !== null ? new Date(NOW + endOffsetMs).toISOString() : null,
    trigger: 'auto',
    reason: 'low soil',
    result: 'completed',
    ...over,
  };
}

describe('summarizeTelemetry', () => {
  it('handles empty inputs safely', () => {
    const summary = summarizeTelemetry([], [], NOW, 7);
    expect(summary).toEqual({
      window_days: 7,
      sample_count: 0,
      span_hours: 0,
      latest_age_s: null,
      nodes: [],
      stats: {
        soil_pct: null,
        t: null,
        rh: null,
        light_pct: null,
        vpd_kpa_avg: null,
      },
      watering: {
        total_runs: 0,
        auto_runs: 0,
        manual_runs: 0,
        failed_or_aborted_runs: 0,
        total_runtime_s: 0,
        avg_run_s: null,
        max_run_s: null,
        runs_per_day: 0,
        median_interval_s: null,
      },
      soil_dynamics: {
        runs_with_rebound: 0,
        runs_without_response: 0,
        rebound_pct_avg: null,
        rebound_per_10s_avg: null,
        dry_down_pct_per_hour: null,
      },
    });
  });

  it('filters readings and events to the requested window and computes stats and VPD', () => {
    const readings = [
      reading(-8 * D, { soil_pct: 99, node_id: 'old-node' }), // excluded: older than 7d
      reading(5_000, { soil_pct: 10, node_id: 'future-node' }), // excluded: in future
      reading(-2 * D, { soil_pct: 60, t: 20, rh: 50, light_pct: 40, node_id: 'node-b' }),
      reading(-1 * D, { soil_pct: 40, t: 24, rh: 60, light_pct: 60, node_id: 'node-a' }),
    ];
    const events = [
      event(-9 * D, -9 * D + 20_000), // excluded
      event(-1 * D, -1 * D + 30_000),
    ];
    const summary = summarizeTelemetry(readings, events, NOW, 7);
    expect(summary.sample_count).toBe(2);
    expect(summary.span_hours).toBe(24);
    expect(summary.latest_age_s).toBe(86_400);
    expect(summary.nodes).toEqual(['node-a', 'node-b']);
    expect(summary.stats.soil_pct).toEqual({ min: 40, avg: 50, max: 60, count: 2 });
    expect(summary.stats.t).toEqual({ min: 20, avg: 22, max: 24, count: 2 });
    expect(summary.stats.rh).toEqual({ min: 50, avg: 55, max: 60, count: 2 });
    expect(summary.stats.light_pct).toEqual({ min: 40, avg: 50, max: 60, count: 2 });
    // VPD at (20C, 50%) ≈ 1.17 kPa; at (24C, 60%) ≈ 1.19 kPa => avg ≈ 1.18 kPa
    expect(summary.stats.vpd_kpa_avg).toBeCloseTo(1.18, 2);
    expect(summary.watering.total_runs).toBe(1);
    expect(summary.watering.runs_per_day).toBe(1);
  });

  it('computes watering counts, durations, and median interval', () => {
    const events = [
      event(-5 * H, -5 * H + 20_000, { trigger: 'auto', result: 'completed' }),
      event(-4 * H, -4 * H + 40_000, { trigger: 'manual', result: 'stopped' }),
      event(-2 * H, -2 * H + 30_000, { trigger: 'auto', result: 'failed' }),
    ];
    const summary = summarizeTelemetry([], events, NOW, 7);
    expect(summary.watering.total_runs).toBe(3);
    expect(summary.watering.auto_runs).toBe(2);
    expect(summary.watering.manual_runs).toBe(1);
    expect(summary.watering.failed_or_aborted_runs).toBe(1);
    expect(summary.watering.total_runtime_s).toBe(90);
    expect(summary.watering.avg_run_s).toBe(30);
    expect(summary.watering.max_run_s).toBe(40);
    // Gaps: (1h - 20s = 3580s), (2h - 40s = 7160s) -> median = 5370s
    expect(summary.watering.median_interval_s).toBe(5370);
  });

  it('detects soil rebound and runs without soil response', () => {
    const readings = [
      reading(-10 * H - 60_000, { soil_pct: 25 }),
      reading(-10 * H + 5 * 60_000, { soil_pct: 45 }), // +20% over 20s => +10% / 10s
      reading(-5 * H - 60_000, { soil_pct: 30 }),
      reading(-5 * H + 5 * 60_000, { soil_pct: 30.4 }), // +0.4% => no response
    ];
    const events = [
      event(-10 * H, -10 * H + 20_000, { result: 'completed' }),
      event(-5 * H, -5 * H + 20_000, { result: 'stopped' }),
    ];
    const summary = summarizeTelemetry(readings, events, NOW, 7);
    expect(summary.soil_dynamics.runs_with_rebound).toBe(1);
    expect(summary.soil_dynamics.runs_without_response).toBe(1);
    expect(summary.soil_dynamics.rebound_pct_avg).toBe(10.2);
    expect(summary.soil_dynamics.rebound_per_10s_avg).toBe(5.1);
  });

  it('computes dry-down slope across segments split by irrigation and long gaps', () => {
    const readings = [
      // Segment 1: 4h, drops 60 -> 52 (8% / 4h)
      reading(-20 * H, { soil_pct: 60 }),
      reading(-16 * H, { soil_pct: 52 }),
      // Interrupted by irrigation at -15.5H
      // Segment 2: 2h, drops 65 -> 59 (6% / 2h)
      reading(-15 * H, { soil_pct: 65 }),
      reading(-13 * H, { soil_pct: 59 }),
      // Gap > 6h (-13H to -5H = 8h)
      // Segment 3: 4h, drops 40 -> 34 (6% / 4h)
      reading(-5 * H, { soil_pct: 40 }),
      reading(-1 * H, { soil_pct: 34 }),
    ];
    const events = [
      event(-15.5 * H, -15.5 * H + 30_000),
    ];
    const summary = summarizeTelemetry(readings, events, NOW, 7);
    // Total drop = 8 + 6 + 6 = 20%, total hours = 4 + 2 + 4 = 10h => 2.0 %/h
    expect(summary.soil_dynamics.dry_down_pct_per_hour).toBe(2);
  });
});
