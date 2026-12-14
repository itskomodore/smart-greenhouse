import { iso } from '../actuator/clock.js';
import { FORECAST_MAX_AGE_MS, type ForecastSnapshot } from './forecast.js';

const MINUTE_MS = 60_000;
const HISTORY_MS = 30 * MINUTE_MS;
const MIN_SAMPLE_SPAN_MS = 15 * MINUTE_MS;
const MAX_DEFERRAL_MS = 120 * MINUTE_MS;
const MIN_RAIN_MM = 1;
const MIN_RAIN_PROBABILITY_PCT = 70;
const CRITICAL_MARGIN_PCT = 5;

export type WeatherMode = 'disabled' | 'observe' | 'enabled';

export interface IrrigationAdvice {
  mode: WeatherMode;
  forecast_status: 'disabled' | 'unavailable' | 'fresh' | 'stale';
  forecast_fetched_at: string | null;
  recommendation: 'threshold' | 'defer';
  reason: string;
  defer_until: string | null;
  evaluated_at: string | null;
}

interface MoisturePoint {
  ts: number;
  soil_pct: number;
}

interface IrrigationEvaluation {
  now: number;
  latest: MoisturePoint | null;
  autoStartAllowed: boolean;
  autoRunActive?: boolean;
  lowThreshold: number;
  staleTimeoutMs: number;
  dryRaw: number;
  wetRaw: number;
}

export const DISABLED_ADVICE: IrrigationAdvice = {
  mode: 'disabled',
  forecast_status: 'disabled',
  forecast_fetched_at: null,
  recommendation: 'threshold',
  reason: 'Weather advice is disabled',
  defer_until: null,
  evaluated_at: null,
};

/** Synchronous advice evaluated by the controller. This class never sends pump commands. */
export class RainAdvisor {
  private forecast: ForecastSnapshot | null = null;
  private samples: MoisturePoint[] = [];
  private sensorId: string | null = null;
  private calibration: string | null = null;
  // A reboot starts with the episode unavailable until live readings or a confirmed run reset it.
  private episode: 'unavailable' | 'ready' | 'deferred' = 'unavailable';
  private deadline: number | null = null;
  private previousEvaluation: number | null = null;
  private current: IrrigationAdvice;

  constructor(
    private readonly mode: Exclude<WeatherMode, 'disabled'>,
    private readonly onTransition: (advice: IrrigationAdvice) => void = () => {},
  ) {
    this.current = {
      ...DISABLED_ADVICE,
      mode,
      forecast_status: 'unavailable',
      reason: 'Waiting for a usable forecast',
    };
  }

  setForecast(snapshot: ForecastSnapshot): void {
    this.forecast = snapshot;
  }

  acceptReading(sample: MoisturePoint, sensorId: string, dryRaw: number, wetRaw: number, rebaseline = false): void {
    const calibration = `${dryRaw}/${wetRaw}`;
    if (sensorId !== this.sensorId || calibration !== this.calibration || rebaseline) {
      this.samples = [];
      this.sensorId = sensorId;
      this.calibration = calibration;
    }
    const last = this.samples.at(-1);
    if (last && last.ts >= sample.ts) return;
    const recent = this.samples.filter((point) => point.ts >= sample.ts - HISTORY_MS);
    // Keep one sample per minute to bound memory when ingest receives a burst.
    if (last && Math.floor(last.ts / MINUTE_MS) === Math.floor(sample.ts / MINUTE_MS)) recent.pop();
    recent.push(sample);
    this.samples = recent;
  }

  completeRun(): void {
    this.samples = [];
    this.resetEpisode();
  }

  cancelDeferral(): void {
    if (this.episode === 'deferred') this.endDeferral();
  }

  read(now: number): IrrigationAdvice {
    const status = this.forecastStatus(now);
    const current = {
      ...this.current,
      forecast_status: status,
      forecast_fetched_at: this.forecast ? iso(this.forecast.fetchedAtMs) : null,
    };
    if (current.recommendation !== 'defer') return current;
    if (status !== 'fresh') {
      return { ...current, recommendation: 'threshold', reason: 'Forecast expired or unavailable', defer_until: null };
    }
    if (this.deadline === null || now >= this.deadline) {
      return { ...current, recommendation: 'threshold', reason: 'Rain deferral ended', defer_until: null };
    }
    return current;
  }

  /** True only when enabled and the otherwise eligible automatic start should wait. */
  evaluate(input: IrrigationEvaluation): boolean {
    const { now, latest, lowThreshold } = input;
    if (this.previousEvaluation !== null && now < this.previousEvaluation) this.cancelDeferral();
    this.previousEvaluation = now;
    const fresh = latest !== null && latest.ts <= now && now - latest.ts <= input.staleTimeoutMs;
    if (fresh && latest.soil_pct >= lowThreshold) this.resetEpisode();

    const status = this.forecastStatus(now);
    const reason = this.thresholdReason(input, fresh, status);
    if (reason !== null) {
      this.cancelDeferral();
      this.publish(now, status, 'threshold', reason);
      return false;
    }

    const hour = this.forecast?.hours.find((candidate) => this.deadline === null
      ? candidate.startMs >= now && candidate.endMs <= now + MAX_DEFERRAL_MS
      : candidate.endMs === this.deadline);
    if (!hour || hour.rainMm < MIN_RAIN_MM || hour.probabilityPct < MIN_RAIN_PROBABILITY_PCT) {
      this.cancelDeferral();
      this.publish(now, status, 'threshold', 'No qualifying rain in the forecast window');
      return false;
    }

    const recent = this.samples.filter((point) => point.ts >= now - HISTORY_MS && point.ts <= now);
    const oldest = recent[0];
    const newest = recent.at(-1);
    if (
      recent.length < 3 || !oldest || !newest || newest.ts - oldest.ts < MIN_SAMPLE_SPAN_MS ||
      newest.ts !== latest?.ts || this.calibration !== `${input.dryRaw}/${input.wetRaw}`
    ) {
      this.cancelDeferral();
      this.publish(now, status, 'threshold', 'Insufficient recent moisture history');
      return false;
    }

    // Project the steepest observed decline. Rising readings never raise the projection.
    const decline = recent.slice(1).reduce((rate, point, index) => {
      const previous = recent[index]!;
      return Math.max(rate, (previous.soil_pct - point.soil_pct) / (point.ts - previous.ts));
    }, 0);
    const floor = Math.max(0, lowThreshold - CRITICAL_MARGIN_PCT);
    if (newest.soil_pct - decline * (hour.endMs - newest.ts) <= floor) {
      this.cancelDeferral();
      this.publish(now, status, 'threshold', 'Moisture could reach the critical floor before rain');
      return false;
    }

    this.episode = 'deferred';
    this.deadline = hour.endMs;
    this.publish(now, status, 'defer', 'Rain expected before soil reaches the critical floor');
    return this.mode === 'enabled';
  }

  private thresholdReason(
    input: IrrigationEvaluation,
    fresh: boolean,
    status: IrrigationAdvice['forecast_status'],
  ): string | null {
    if (this.deadline !== null && input.now >= this.deadline) return 'Rain deferral deadline reached';
    const observingRun = this.mode === 'observe' && this.episode === 'deferred' && input.autoRunActive;
    if ((!input.autoStartAllowed && !observingRun) || !fresh) return 'Automatic start conditions are not met';
    if (input.latest && input.latest.soil_pct <= Math.max(0, input.lowThreshold - CRITICAL_MARGIN_PCT)) {
      return 'Soil is at or below the critical moisture floor';
    }
    if (status !== 'fresh') return 'Forecast expired or unavailable';
    if (this.episode === 'unavailable') return 'Rain deferral unavailable for this dry episode';
    return null;
  }

  private forecastStatus(now: number): IrrigationAdvice['forecast_status'] {
    if (!this.forecast) return 'unavailable';
    const age = now - this.forecast.fetchedAtMs;
    return age >= 0 && age < FORECAST_MAX_AGE_MS ? 'fresh' : 'stale';
  }

  private resetEpisode(): void {
    this.episode = 'ready';
    this.deadline = null;
  }

  private endDeferral(): void {
    this.episode = 'unavailable';
    this.deadline = null;
  }

  private publish(
    now: number,
    status: IrrigationAdvice['forecast_status'],
    recommendation: IrrigationAdvice['recommendation'],
    reason: string,
  ): void {
    const previous = this.current;
    const deferUntil = this.deadline === null ? null : iso(this.deadline);
    this.current = {
      mode: this.mode,
      forecast_status: status,
      forecast_fetched_at: this.forecast ? iso(this.forecast.fetchedAtMs) : null,
      recommendation,
      reason,
      defer_until: deferUntil,
      evaluated_at: iso(now),
    };
    if (previous.forecast_status !== status || previous.recommendation !== recommendation ||
      previous.reason !== reason || previous.defer_until !== deferUntil) {
      this.onTransition(this.current);
    }
  }
}
