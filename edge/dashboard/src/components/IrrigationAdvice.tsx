import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api.js';
import type { IrrigationAdvice as Advice } from '../types.js';

type LoadState = 'loading' | 'online' | 'offline' | 'unsupported';

function formatTime(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function IrrigationAdvice() {
  const [advice, setAdvice] = useState<Advice | null>(null);
  const [state, setState] = useState<LoadState>('loading');

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await api.irrigationAdvice();
        if (!active) return;
        setAdvice(next);
        setState('online');
      } catch (error) {
        if (!active) return;
        setState(error instanceof ApiError && error.status === 404 ? 'unsupported' : 'offline');
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const fetchedAt = formatTime(advice?.forecast_fetched_at ?? null);
  const deferUntil = formatTime(advice?.defer_until ?? null);
  const mode = advice?.mode;
  const applied = mode === 'enabled';
  const recommendation = advice?.recommendation === 'defer' ? 'Defer irrigation' : 'Use threshold rules';
  const evaluatedAt = formatTime(advice?.evaluated_at ?? null);

  return (
    <section className="card advice-card" aria-labelledby="advice-title">
      <div className="advice-heading">
        <h2 id="advice-title">Irrigation advice</h2>
        {mode && <span className={`badge advice-mode advice-mode-${mode}`}>{mode === 'enabled' ? 'Enabled' : mode === 'observe' ? 'Observe' : 'Disabled'}</span>}
      </div>
      {advice ? (
        <>
          <p className="advice-result">{recommendation}</p>
          <p className="advice-reason">{advice.reason}</p>
          {advice.recommendation === 'defer' && deferUntil && <p className="meta">Defer until {deferUntil}</p>}
          <div className="advice-meta">
            <span>{applied ? 'Applied to automatic irrigation' : mode === 'observe' ? 'Automatic irrigation uses threshold rules' : 'Weather advice disabled'}</span>
            <span>
              Forecast: {advice.forecast_status === 'fresh' ? 'Fresh' : advice.forecast_status === 'stale' ? 'Stale' : advice.forecast_status === 'disabled' ? 'Disabled' : 'Unavailable'}
              {fetchedAt ? ` · fetched ${fetchedAt}` : ''}
            </span>
          </div>
        </>
      ) : (
        <p className="advice-reason">{state === 'unsupported' ? 'This backend does not provide irrigation advice.' : state === 'loading' ? 'Loading irrigation advice…' : 'Irrigation advice unavailable on this device.'}</p>
      )}
      {state === 'offline' && <p className="meta">Check connection · retrying every 30 seconds</p>}
      {state === 'unsupported' && <p className="meta">Retrying every 30 seconds</p>}
      {state === 'online' && evaluatedAt && <p className="meta">Evaluated {evaluatedAt}</p>}
    </section>
  );
}
