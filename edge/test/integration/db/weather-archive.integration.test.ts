import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openSqlite, migrateSqlite } from '../../../src/infrastructure/database/sqlite.js';
import { createWeatherArchive } from '../../../src/modules/weather/repositories/weather.repository.js';

describe('weather archive (integration)', () => {
  let db: DatabaseSync;
  beforeAll(() => { db = openSqlite(':memory:'); migrateSqlite(db); });
  afterAll(() => db.close());

  it('archives forecasts and decisions idempotently, in evaluation order', async () => {
    const archive = createWeatherArchive(db);
    const forecast = {
      fetchedAtMs: Date.parse('2026-06-01T08:00:00.000Z'),
      hours: [{ startMs: Date.parse('2026-06-01T09:00:00.000Z'), endMs: Date.parse('2026-06-01T10:00:00.000Z'), rainMm: 2.5, probabilityPct: 70 }],
    };
    await archive.saveForecast(forecast);
    await archive.saveForecast(forecast);
    const forecastRows = db.prepare('SELECT fetched_at, rain_samples FROM weather_forecasts').all();
    expect(forecastRows.length).toBe(1);
    expect(forecastRows[0]!.fetched_at).toBe('2026-06-01T08:00:00.000Z');
    expect(JSON.parse(forecastRows[0]!.rain_samples as string)[0]).toMatchObject({ rain_mm: 2.5, probability_pct: 70 });

    const base = { mode: 'enabled' as const, forecast_status: 'fresh' as const,
      forecast_fetched_at: '2026-06-01T08:00:00.000Z', recommendation: 'defer' as const,
      reason: 'rain expected', defer_until: '2026-06-01T10:00:00.000Z' };
    const eventId = randomUUID();
    await archive.saveDecision({ ...base, evaluated_at: '2026-06-01T08:05:00.000Z' }, eventId);
    await archive.saveDecision({ ...base, evaluated_at: '2026-06-01T08:05:00.000Z' }, eventId);
    await archive.saveDecision({ ...base, recommendation: 'threshold', reason: 'rain cleared', defer_until: null,
      evaluated_at: '2026-06-01T10:05:00.000Z' });
    const decisions = db.prepare('SELECT recommendation FROM weather_decisions ORDER BY evaluated_at, id').all();
    expect(decisions.map((row) => row.recommendation)).toEqual(['defer', 'threshold']);
  });

  it('purges old forecast and decision rows, keeps recent rows', async () => {
    const archive = createWeatherArchive(db);
    const old = new Date(Date.now() - 20 * 86400000).toISOString();
    const now = new Date().toISOString();
    db.prepare("INSERT INTO weather_forecasts (fetched_at, rain_samples) VALUES (?, '[]'), (?, '[]')").run(old, now);
    db.prepare(`INSERT INTO weather_decisions (event_id, mode, forecast_status, recommendation, reason, evaluated_at)
      VALUES (?, 'observe', 'unavailable', 'threshold', 'old', ?),
      (?, 'observe', 'unavailable', 'threshold', 'new', ?)`).run(randomUUID(), old, randomUUID(), now);
    await archive.purgeOlderThan(10);
    expect(db.prepare('SELECT count(*) AS count FROM weather_forecasts').get()!.count).toBe(1);
    expect(db.prepare('SELECT reason FROM weather_decisions').all().map((row) => row.reason)).toEqual(['new']);
  });
});
