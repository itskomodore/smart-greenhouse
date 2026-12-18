import { describe, expect, it } from 'vitest';
import { T0 } from '../../support/actuator/test-support.js';
import { RainAdvisor } from '../../../src/modules/weather/services/weather-advice.service.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const deadline = T0 + HOUR;

function input(now: number, soil_pct: number) {
  return {
    now,
    latest: { ts: now, soil_pct },
    autoStartAllowed: soil_pct < 30,
    lowThreshold: 30,
    staleTimeoutMs: 15 * MINUTE,
    dryRaw: 3000,
    wetRaw: 1200,
  };
}

function record(advisor: RainAdvisor, ts: number, soil_pct: number, sensor = 'soil-1') {
  advisor.acceptReading({ ts, soil_pct }, sensor, 3000, 1200);
}

function forecast(advisor: RainAdvisor, fetchedAtMs = T0, endMs = deadline) {
  advisor.setForecast({
    fetchedAtMs,
    hours: [{ startMs: endMs - HOUR, endMs, rainMm: 2, probabilityPct: 80 }],
  });
}

function ready() {
  const transitions: string[] = [];
  const advisor = new RainAdvisor('enabled', (advice) => transitions.push(advice.recommendation));
  advisor.evaluate(input(T0 - 31 * MINUTE, 31));
  for (const minutes of [16, 8, 0]) record(advisor, T0 - minutes * MINUTE, 29);
  forecast(advisor);
  return { advisor, transitions };
}

describe('RainAdvisor', () => {
  it('keeps the original deadline even when the forecast moves rain later', () => {
    const { advisor } = ready();
    expect(advisor.evaluate(input(T0, 29))).toBe(true);
    forecast(advisor, T0 + MINUTE, deadline + HOUR);
    record(advisor, T0 + MINUTE, 29);
    expect(advisor.evaluate(input(T0 + MINUTE, 29))).toBe(false);
    expect(advisor.evaluate(input(T0 + 2 * MINUTE, 29))).toBe(false);
  });

  it('starts a new dry episode only after threshold recovery or a completed run', () => {
    const { advisor } = ready();
    expect(advisor.evaluate(input(T0, 29))).toBe(true);
    for (const minutes of [44, 52, 60]) record(advisor, T0 + minutes * MINUTE, 29);
    forecast(advisor, deadline, deadline + HOUR);
    expect(advisor.evaluate(input(deadline, 29))).toBe(false);
    expect(advisor.read(deadline).reason).toBe('Rain deferral deadline reached');
    expect(advisor.evaluate(input(deadline, 29))).toBe(false);
    advisor.completeRun();
    for (const minutes of [1, 9, 17]) record(advisor, deadline + minutes * MINUTE, 29);
    forecast(advisor, deadline + 17 * MINUTE, deadline + 2 * HOUR);
    expect(advisor.evaluate(input(deadline + 17 * MINUTE, 29))).toBe(true);
  });

  it('falls back at the 90-minute freshness limit during a long deferral', () => {
    const { advisor } = ready();
    const start = T0 + MINUTE;
    record(advisor, start, 29);
    forecast(advisor, start, T0 + 2 * HOUR);
    expect(advisor.evaluate(input(start, 29))).toBe(true);
    const staleAt = start + 90 * MINUTE;
    for (const minutes of [16, 8, 0]) record(advisor, staleAt - minutes * MINUTE, 29);
    expect(advisor.evaluate(input(staleAt, 29))).toBe(false);
    expect(advisor.read(staleAt)).toMatchObject({ forecast_status: 'stale', defer_until: null });
  });

  it.each([['critical floor', 25], ['projected drying', 28]] as const)(
    'ends a deferral when moisture reaches the %s', (_case, soil) => {
      const { advisor } = ready();
      expect(advisor.evaluate(input(T0, 29))).toBe(true);
      record(advisor, T0 + MINUTE, soil);
      expect(advisor.evaluate(input(T0 + MINUTE, soil))).toBe(false);
    },
  );

  it('requires one sensor and a full sample window, and logs only transitions', () => {
    const { advisor, transitions } = ready();
    forecast(advisor, T0, T0 + 2 * HOUR);
    for (const minutes of [1, 2]) {
      record(advisor, T0 + minutes * MINUTE, 29, 'different');
      expect(advisor.evaluate(input(T0 + minutes * MINUTE, 29))).toBe(false);
    }
    expect(advisor.read(T0 + 2 * MINUTE).reason).toBe('Insufficient recent moisture history');
    expect(transitions).toEqual(['threshold', 'threshold']);
  });
});
