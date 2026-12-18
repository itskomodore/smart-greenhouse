import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../../src/infrastructure/logger.js';
import { startForecastJob } from '../../../src/modules/weather/services/forecast.service.js';

const now = Date.UTC(2026, 0, 1, 12, 30);
const data = () => ({ hourly: {
  time: Array.from({ length: 48 }, (_, i) => (Date.UTC(2026, 0, 1) / 1000) + i * 3600),
  rain: Array(48).fill(0.5), precipitation_probability: Array(48).fill(25),
} });
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };
const log = createLogger('test', 'silent');
afterEach(() => { vi.useRealTimers(); });

describe('forecast job', () => {
  it('requests UTC hourly forecast and emits next 24 hours', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(data())));
    const onSnapshot = vi.fn();
    const job = startForecastJob({ latitude: 50, longitude: 4, log, onSnapshot, fetch: fetcher, now: () => now });
    await flush();
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.searchParams.get('hourly')).toBe('rain,precipitation_probability');
    expect(url.searchParams.get('timeformat')).toBe('unixtime');
    expect(url.searchParams.get('latitude')).toBe('50');
    expect(onSnapshot).toHaveBeenCalledOnce();
    expect(onSnapshot.mock.calls[0]![0]).toMatchObject({ fetchedAtMs: now, hours: Array(24).fill(expect.objectContaining({ rainMm: 0.5, probabilityPct: 25 })) });
    expect(onSnapshot.mock.calls[0]![0].hours[0]).toMatchObject({ startMs: now - 30 * 60_000, endMs: now + 30 * 60_000 });
    job.stop();
  });
  it('rejects malformed values and incomplete data', async () => {
    vi.useFakeTimers();
    const invalid = data(); invalid.hourly.rain[20] = -1;
    const onSnapshot = vi.fn();
    const warn = vi.fn();
    const job = startForecastJob({ latitude: 0, longitude: 0, log: { warn } as unknown as typeof log, onSnapshot, fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(invalid))), now: () => now });
    await flush();
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    job.stop();
  });
  it('times out hung requests, avoids overlap, and stops cleanly', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const warn = vi.fn();
    const onSnapshot = vi.fn();
    const job = startForecastJob({ latitude: 0, longitude: 0, log: { warn } as unknown as typeof log, onSnapshot, fetch: fetcher, intervalMs: 1000, timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(warn).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    job.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(warn).toHaveBeenCalledOnce();
    expect(onSnapshot).not.toHaveBeenCalled();
  });
});
