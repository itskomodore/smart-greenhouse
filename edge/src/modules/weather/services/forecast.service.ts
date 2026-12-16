import type { Logger } from '../../../infrastructure/logger.js';

export type ForecastHour = { startMs: number; endMs: number; rainMm: number; probabilityPct: number };
export type ForecastSnapshot = { fetchedAtMs: number; hours: ForecastHour[] };
export const FORECAST_MAX_AGE_MS = 90 * 60_000;

const HOUR_MS = 60 * 60_000;

type Options = {
  latitude: number;
  longitude: number;
  log: Pick<Logger, 'warn'>;
  onSnapshot: (snapshot: ForecastSnapshot) => void;
  fetch?: typeof fetch;
  now?: () => number;
  intervalMs?: number;
  timeoutMs?: number;
};

function parseForecast(data: unknown, fetchedAtMs: number): ForecastSnapshot {
  if (typeof data !== 'object' || data === null || !('hourly' in data)) throw new Error('Invalid forecast');
  const hourly = data.hourly;
  if (
    typeof hourly !== 'object' || hourly === null || !('time' in hourly) ||
    !('rain' in hourly) || !('precipitation_probability' in hourly)
  ) {
    throw new Error('Invalid hourly forecast');
  }
  const { time, rain, precipitation_probability: probability } = hourly;
  if (
    !Array.isArray(time) || !Array.isArray(rain) || !Array.isArray(probability) ||
    time.length !== rain.length || time.length !== probability.length
  ) {
    throw new Error('Invalid forecast arrays');
  }
  const hours: ForecastHour[] = [];
  for (let i = 0; i < time.length; i++) {
    const seconds: unknown = time[i];
    if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds % 3600 !== 0) {
      throw new Error('Invalid forecast time');
    }
    const endMs = seconds * 1000;
    if (!Number.isSafeInteger(endMs) || (i > 0 && endMs !== time[i - 1] * 1000 + HOUR_MS)) {
      throw new Error('Invalid forecast time');
    }
    if (endMs <= fetchedAtMs) continue;

    const rainMm: unknown = rain[i];
    const probabilityPct: unknown = probability[i];
    if (
      typeof rainMm !== 'number' || !Number.isFinite(rainMm) || rainMm < 0 ||
      typeof probabilityPct !== 'number' || !Number.isFinite(probabilityPct) || probabilityPct < 0 || probabilityPct > 100
    ) {
      throw new Error('Invalid forecast value');
    }
    hours.push({ startMs: endMs - HOUR_MS, endMs, rainMm, probabilityPct });
    if (hours.length === 24) break;
  }
  if (hours.length !== 24 || hours[0]!.startMs > fetchedAtMs) throw new Error('Incomplete forecast');
  return { fetchedAtMs, hours };
}

export function startForecastJob(options: Options): { stop(): void } {
  const fetchForecast = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let stopped = false;
  let running = false;
  let cancelPending: (() => void) | undefined;

  async function run(): Promise<void> {
    if (stopped || running) return;
    running = true;
    const abort = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const cancellation = new Promise<never>((_, reject) => {
      cancelPending = () => {
        abort.abort();
        reject(new Error('Forecast cancelled'));
      };
      timeout = setTimeout(() => {
        abort.abort();
        reject(new Error('Forecast timed out'));
      }, options.timeoutMs ?? 5_000);
    });
    try {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.search = new URLSearchParams({
        latitude: String(options.latitude),
        longitude: String(options.longitude),
        hourly: 'rain,precipitation_probability',
        timeformat: 'unixtime',
        timezone: 'GMT',
        forecast_days: '3',
      }).toString();
      const request = async () => {
        const response = await fetchForecast(url, { signal: abort.signal });
        if (!response.ok) throw new Error(`Forecast HTTP ${response.status}`);
        return response.json() as Promise<unknown>;
      };
      const data = await Promise.race([request(), cancellation]);
      if (!stopped) options.onSnapshot(parseForecast(data, now()));
    } catch (err) {
      if (!stopped) options.log.warn({ err }, 'Forecast fetch failed');
    } finally {
      clearTimeout(timeout);
      cancelPending = undefined;
      running = false;
    }
  }
  void run();
  const timer = setInterval(() => void run(), options.intervalMs ?? 30 * 60_000);
  timer.unref();
  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      cancelPending?.();
    },
  };
}
