import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { IrrigationAdvice } from '../weather/advice.js';
import type { ForecastSnapshot } from '../weather/forecast.js';

export function createWeatherArchive(pool: Pick<Pool, 'query'>) {
  return {
    async saveForecast(snapshot: ForecastSnapshot): Promise<void> {
      const hours = snapshot.hours.map((hour) => ({
        start: new Date(hour.startMs).toISOString(),
        end: new Date(hour.endMs).toISOString(),
        rain_mm: hour.rainMm,
        probability_pct: hour.probabilityPct,
      }));
      await pool.query(
        `INSERT INTO weather_forecasts (fetched_at, period_start, period_end, rain_samples)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (fetched_at) DO NOTHING`,
        [new Date(snapshot.fetchedAtMs).toISOString(), hours.length ? hours[0]!.start : null,
          hours.length ? hours[hours.length - 1]!.end : null, JSON.stringify(hours)],
      );
    },

    async saveDecision(decision: IrrigationAdvice, eventId = randomUUID()): Promise<void> {
      await pool.query(
        `INSERT INTO weather_decisions
           (event_id, mode, forecast_status, forecast_fetched_at, recommendation, reason, defer_until, evaluated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (event_id) DO NOTHING`,
        [eventId, decision.mode, decision.forecast_status, decision.forecast_fetched_at,
          decision.recommendation, decision.reason, decision.defer_until, decision.evaluated_at],
      );
    },

    async purgeOlderThan(days: number): Promise<void> {
      if (!Number.isFinite(days) || days < 0) throw new RangeError('days must be a finite non-negative number');
      await pool.query(`DELETE FROM weather_forecasts WHERE fetched_at < now() - ($1 * interval '1 day')`, [days]);
      await pool.query(`DELETE FROM weather_decisions WHERE COALESCE(evaluated_at, created_at) < now() - ($1 * interval '1 day')`, [days]);
    },
  };
}
