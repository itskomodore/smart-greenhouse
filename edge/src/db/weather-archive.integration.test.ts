import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg, { type Pool } from 'pg';
import { createLogger } from '../log.js';
import { migrate } from './migrate.js';
import { createWeatherArchive } from './weather-archive.js';

const URL_TEST = process.env.DATABASE_URL_TEST;

describe.skipIf(!URL_TEST)('weather archive (integration)', () => {
  let admin: Pool;
  let pool: Pool;
  const schema = `gh_weather_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: URL_TEST });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString: URL_TEST, options: `-c search_path=${schema}` });
    await migrate(pool, { log: createLogger('test', 'silent') });
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.end();
  });

  it('archives forecasts and decisions idempotently, in evaluation order', async () => {
    const archive = createWeatherArchive(pool);
    const forecast = {
      fetchedAtMs: Date.parse('2026-06-01T08:00:00.000Z'),
      hours: [{ startMs: Date.parse('2026-06-01T09:00:00.000Z'), endMs: Date.parse('2026-06-01T10:00:00.000Z'), rainMm: 2.5, probabilityPct: 70 }],
    };
    await archive.saveForecast(forecast);
    await archive.saveForecast(forecast);
    const forecastRows = await pool.query('SELECT fetched_at, rain_samples FROM weather_forecasts');
    expect(forecastRows.rowCount).toBe(1);
    expect(forecastRows.rows[0].fetched_at.toISOString()).toBe('2026-06-01T08:00:00.000Z');
    expect(forecastRows.rows[0].rain_samples[0]).toMatchObject({ rain_mm: 2.5, probability_pct: 70 });

    const base = { mode: 'enabled' as const, forecast_status: 'fresh' as const,
      forecast_fetched_at: '2026-06-01T08:00:00.000Z', recommendation: 'defer' as const,
      reason: 'rain expected', defer_until: '2026-06-01T10:00:00.000Z' };
    const eventId = randomUUID();
    await archive.saveDecision({ ...base, evaluated_at: '2026-06-01T08:05:00.000Z' }, eventId);
    await archive.saveDecision({ ...base, evaluated_at: '2026-06-01T08:05:00.000Z' }, eventId);
    await archive.saveDecision({ ...base, recommendation: 'threshold', reason: 'rain cleared', defer_until: null,
      evaluated_at: '2026-06-01T10:05:00.000Z' });
    const decisions = await pool.query('SELECT recommendation FROM weather_decisions ORDER BY evaluated_at, id');
    expect(decisions.rows.map((row) => row.recommendation)).toEqual(['defer', 'threshold']);
  });

  it('purges old forecast and decision rows, keeps recent rows', async () => {
    const archive = createWeatherArchive(pool);
    await pool.query(`INSERT INTO weather_forecasts (fetched_at, rain_samples) VALUES
      (now() - interval '20 days', '[]'::jsonb), (now(), '[]'::jsonb)`);
    await pool.query(`INSERT INTO weather_decisions (event_id, mode, forecast_status, recommendation, reason, evaluated_at)
      VALUES ($1, 'observe', 'unavailable', 'threshold', 'old', now() - interval '20 days'),
      ($2, 'observe', 'unavailable', 'threshold', 'new', now())`, [randomUUID(), randomUUID()]);
    await archive.purgeOlderThan(10);
    expect((await pool.query('SELECT count(*)::int AS count FROM weather_forecasts')).rows[0].count).toBe(1);
    expect((await pool.query('SELECT reason FROM weather_decisions')).rows.map((row) => row.reason)).toEqual(['new']);
  });
});
