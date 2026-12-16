import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { IrrigationAdvice } from '../services/weather-advice.service.js';
import type { ForecastSnapshot } from '../services/forecast.service.js';

export function createWeatherArchive(db: DatabaseSync) {
  return {
    async saveForecast(snapshot: ForecastSnapshot): Promise<void> {
      const hours = snapshot.hours.map((hour) => ({
        start: new Date(hour.startMs).toISOString(),
        end: new Date(hour.endMs).toISOString(),
        rain_mm: hour.rainMm,
        probability_pct: hour.probabilityPct,
      }));
      db.prepare(`INSERT INTO weather_forecasts (fetched_at, period_start, period_end, rain_samples)
         VALUES (?, ?, ?, ?) ON CONFLICT (fetched_at) DO NOTHING`).run(
        new Date(snapshot.fetchedAtMs).toISOString(), hours.length ? hours[0]!.start : null,
        hours.length ? hours[hours.length - 1]!.end : null, JSON.stringify(hours),
      );
    },
    async saveDecision(decision: IrrigationAdvice, eventId = randomUUID()): Promise<void> {
      const iso = (value: string | null) => value === null ? null : new Date(value).toISOString();
      db.prepare(`INSERT INTO weather_decisions
           (event_id, mode, forecast_status, forecast_fetched_at, recommendation, reason, defer_until, evaluated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING`).run(
        eventId, decision.mode, decision.forecast_status, iso(decision.forecast_fetched_at),
        decision.recommendation, decision.reason, iso(decision.defer_until), iso(decision.evaluated_at),
      );
    },
    async purgeOlderThan(days: number): Promise<void> {
      if (!Number.isFinite(days) || days < 0) throw new RangeError('days must be a finite non-negative number');
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      db.prepare('DELETE FROM weather_forecasts WHERE fetched_at < ?').run(cutoff);
      db.prepare('DELETE FROM weather_decisions WHERE COALESCE(evaluated_at, created_at) < ?').run(cutoff);
    },
  };
}
