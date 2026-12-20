import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  cloudApi,
  type AuthUser,
  type EdgeStatus,
  type EdgeSummary,
  type IrrigationEvent,
  type Reading,
  type TimeRange,
} from './api.js';
import {
  AlertIcon,
  CheckIcon,
  DashboardIcon,
  DropletIcon,
  EyeIcon,
  EyeOffIcon,
  HumidityIcon,
  LeafIcon,
  LogOutIcon,
  MoonIcon,
  PumpIcon,
  RefreshIcon,
  SettingsIcon,
  SunIcon,
  SunThemeIcon,
  ThermoIcon,
} from './icons.js';
import { SettingsView } from './SettingsView.js';
import { TrendChart } from './TrendChart.js';

const RANGES: TimeRange[] = ['24h', '7d', '30d'];
const REFRESH_MS = 30_000;
const THEME_KEY = 'sg_theme';

function formatRelative(iso: string | null): string {
  if (!iso) return 'Never';
  const diffS = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (diffS < 60) return `${diffS}s ago`;
  if (diffS < 3600) return `${Math.floor(diffS / 60)}m ago`;
  if (diffS < 86400) return `${Math.floor(diffS / 3600)}h ago`;
  return `${Math.floor(diffS / 86400)}d ago`;
}

function formatDuration(start: string, end: string | null): string {
  if (!end) return 'Running';
  const totalS = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
  if (totalS < 60) return `${totalS}s`;
  const m = Math.floor(totalS / 60);
  const s = totalS % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function clampPct(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function initialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* ignore */ }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(initialTheme);
  const [auth, setAuth] = useState<'loading' | 'setup' | 'signed-out' | 'signed-in'>('loading');
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [view, setView] = useState<'dashboard' | 'settings'>('dashboard');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showAuthPw, setShowAuthPw] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [edges, setEdges] = useState<EdgeSummary[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>('');
  const [range, setRange] = useState<TimeRange>('24h');
  const [status, setStatus] = useState<EdgeStatus | null>(null);
  const [readings, setReadings] = useState<Reading[]>([]);
  const [events, setEvents] = useState<IrrigationEvent[]>([]);
  const [error, setError] = useState('');
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);

  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((kind: 'ok' | 'error', message: string) => {
    setToast({ kind, message });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { window.localStorage.setItem(THEME_KEY, theme); } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    void cloudApi.session()
      .then((res) => {
        if (res.setup_required) setAuth('setup');
        else if (res.authenticated && res.user) {
          setCurrentUser(res.user);
          setAuth('signed-in');
        } else {
          setCurrentUser(null);
          setAuth('signed-out');
        }
      })
      .catch(() => setAuth('signed-out'));
  }, []);

  const loadEdges = useCallback(async () => {
    const data = await cloudApi.edges();
    setEdges(data.edges);
    setSelectedEdgeId((prev) => {
      if (prev && data.edges.some((e) => e.id === prev)) return prev;
      return data.edges[0]?.id ?? '';
    });
  }, []);

  const loadEdgeData = useCallback(async (edgeId: string, activeRange: TimeRange) => {
    const [st, rd, ev] = await Promise.all([
      cloudApi.status(edgeId),
      cloudApi.readings(edgeId, activeRange),
      cloudApi.events(edgeId, 50),
    ]);
    setStatus(st);
    setReadings(rd.readings);
    setEvents(ev.events);
    setLastRefresh(new Date());
  }, []);

  const refresh = useCallback(async (manual = false) => {
    if (auth !== 'signed-in') return;
    if (manual) setRefreshing(true);
    try {
      setError('');
      await loadEdges();
      if (selectedEdgeId && view === 'dashboard') {
        await loadEdgeData(selectedEdgeId, range);
      }
    } catch (err) {
      if ((err as { status?: number }).status === 401) {
        setAuth('signed-out');
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to load data');
    } finally {
      if (manual) setRefreshing(false);
    }
  }, [auth, loadEdges, loadEdgeData, selectedEdgeId, range, view]);

  useEffect(() => {
    if (auth !== 'signed-in') return;
    void refresh(false);
    const timer = window.setInterval(() => void refresh(false), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [auth, refresh]);

  useEffect(() => {
    if (auth !== 'signed-in' || !selectedEdgeId || view !== 'dashboard') return;
    void loadEdgeData(selectedEdgeId, range).catch((err: unknown) => {
      if ((err as { status?: number }).status === 401) {
        setAuth('signed-out');
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to load greenhouse');
    });
  }, [auth, selectedEdgeId, range, view, loadEdgeData]);

  async function onSetup(e: FormEvent) {
    e.preventDefault();
    if (password.length < 8) {
      setLoginError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setLoginError('Passwords do not match');
      return;
    }
    setBusy(true);
    setLoginError('');
    try {
      const res = await cloudApi.setup(username.trim().toLowerCase(), password);
      setCurrentUser(res.user);
      setUsername('');
      setPassword('');
      setConfirmPassword('');
      setAuth('signed-in');
      setView('settings');
      showToast('ok', 'Admin account created. Configure Telegram and your Pi below.');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setBusy(false);
    }
  }

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setLoginError('');
    try {
      const res = await cloudApi.login(username.trim().toLowerCase(), password);
      setCurrentUser(res.user);
      setPassword('');
      setAuth('signed-in');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    await cloudApi.logout().catch(() => undefined);
    setCurrentUser(null);
    setAuth('signed-out');
    setView('dashboard');
    setEdges([]);
    setStatus(null);
    setReadings([]);
    setEvents([]);
  }

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  const toastEl = toast && (
    <div className={`toast ${toast.kind}`} role="status">
      {toast.kind === 'ok' ? <CheckIcon size={16} /> : <AlertIcon size={16} />}
      <span>{toast.message}</span>
    </div>
  );

  if (auth === 'loading') {
    return (
      <main className="center-shell">
        <div className="loading-mark">
          <div className="brand-mark"><LeafIcon size={22} /></div>
          <p className="muted">Connecting to Smart Greenhouse…</p>
        </div>
      </main>
    );
  }

  if (auth === 'setup' || auth === 'signed-out') {
    const isSetup = auth === 'setup';
    return (
      <main className="center-shell auth-bg">
        <button className="icon-btn theme-float" type="button" onClick={toggleTheme} aria-label="Toggle theme">
          {theme === 'dark' ? <SunThemeIcon /> : <MoonIcon />}
        </button>
        <form className="card auth-card" onSubmit={(e) => void (isSetup ? onSetup(e) : onLogin(e))}>
          <div className="brand-mark large"><LeafIcon size={24} /></div>
          <div className="auth-head">
            <h1>{isSetup ? 'Set up your cloud' : 'Smart Greenhouse'}</h1>
            <p className="muted">
              {isSetup
                ? 'Create the initial admin account. Everything is stored securely in D1 — no CLI secrets needed.'
                : 'Sign in with your account to view your greenhouses and Telegram alerts.'}
            </p>
          </div>
          <div className="field">
            <label htmlFor="auth-user">Username</label>
            <input
              id="auth-user"
              type="text"
              placeholder={isSetup ? 'admin' : 'username'}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoFocus
              required
            />
          </div>
          <div className="field">
            <label htmlFor="auth-pw">{isSetup ? 'Password' : 'Password'}</label>
            <div className="input-with-action">
              <input
                id="auth-pw"
                type={showAuthPw ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                required
                minLength={isSetup ? 8 : 1}
              />
              <button
                className="icon-btn"
                type="button"
                aria-label={showAuthPw ? 'Hide password' : 'Show password'}
                onClick={() => setShowAuthPw((v) => !v)}
              >
                {showAuthPw ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
            {isSetup && <span className="field-hint">Minimum 8 characters.</span>}
          </div>
          {isSetup && (
            <div className="field">
              <label htmlFor="auth-pw-confirm">Confirm password</label>
              <input
                id="auth-pw-confirm"
                type={showAuthPw ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>
          )}
          {loginError && <p className="error-text" role="alert">{loginError}</p>}
          <button className="btn primary full" type="submit" disabled={busy}>
            {busy ? (isSetup ? 'Creating…' : 'Signing in…') : (isSetup ? 'Create password & continue' : 'Sign in')}
          </button>
        </form>
        {toastEl}
      </main>
    );
  }

  const latest = status?.latest_reading ?? null;
  const lowThreshold = asNumber(status?.settings?.low_threshold);
  const highThreshold = asNumber(status?.settings?.high_threshold);
  const pumpOn = status?.edge.pump_state === 'on';

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><LeafIcon size={19} /></div>
          <div className="brand-copy">
            <div className="brand-title-row">
              <h1>{view === 'settings' ? 'Settings' : (status?.edge.name ?? 'Smart Greenhouse')}</h1>
              {view === 'dashboard' && status && (
                <span className={`pill ${status.edge.online ? 'ok' : 'bad'}`}>
                  <span className={`dot ${status.edge.online ? 'ok pulse' : 'bad'}`} />
                  {status.edge.online ? 'Online' : 'Offline'}
                </span>
              )}
            </div>
            {view === 'dashboard' && lastRefresh && (
              <span className="muted small tabular">
                Synced {lastRefresh.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </span>
            )}
          </div>
        </div>

        <div className="topbar-actions">
          {view === 'dashboard' && edges.length > 1 && (
            <select
              value={selectedEdgeId}
              onChange={(e) => setSelectedEdgeId(e.target.value)}
              aria-label="Select greenhouse"
            >
              {edges.map((edge) => (
                <option key={edge.id} value={edge.id}>{edge.name}</option>
              ))}
            </select>
          )}

          <nav className="seg-nav" aria-label="Primary">
            <button
              type="button"
              className={`seg-btn ${view === 'dashboard' ? 'active' : ''}`}
              onClick={() => setView('dashboard')}
            >
              <DashboardIcon size={15} />
              <span>Dashboard</span>
            </button>
            <button
              type="button"
              className={`seg-btn ${view === 'settings' ? 'active' : ''}`}
              onClick={() => setView('settings')}
            >
              <SettingsIcon size={15} />
              <span>Settings</span>
            </button>
          </nav>

          {view === 'dashboard' && (
            <button
              className="icon-btn"
              type="button"
              onClick={() => void refresh(true)}
              aria-label="Refresh telemetry"
              title="Refresh"
            >
              <RefreshIcon className={refreshing ? 'spin' : undefined} />
            </button>
          )}

          <button className="icon-btn" type="button" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle theme">
            {theme === 'dark' ? <SunThemeIcon /> : <MoonIcon />}
          </button>

          {currentUser && (
            <span className="pill neutral" title={`Signed in as ${currentUser.username} (${currentUser.role})`}>
              {currentUser.username}
            </span>
          )}

          <button className="icon-btn" type="button" onClick={() => void onLogout()} aria-label="Sign out" title="Sign out">
            <LogOutIcon />
          </button>
        </div>
      </header>

      {view === 'settings' && currentUser ? (
        <SettingsView currentUser={currentUser} edges={edges} onEdgesChanged={loadEdges} onToast={showToast} />
      ) : (
        <>
          {error && <div className="banner warn" role="alert"><AlertIcon size={17} /> <span>{error}</span></div>}

          {edges.length === 0 ? (
            <section className="card onboarding-card">
              <div className="brand-mark large"><LeafIcon size={24} /></div>
              <h2>Connect your first greenhouse</h2>
              <p className="muted">Start streaming live readings, irrigation history, and Telegram alerts in three quick steps:</p>
              <ol className="steps-list">
                <li><strong>Register your Pi</strong> in Settings to generate an edge token.</li>
                <li><strong>Paste the snippet</strong> into <code>/etc/greenhouse/edge.env</code> on your Raspberry Pi.</li>
                <li><strong>Restart</strong> with <code>sudo systemctl restart greenhouse-edge</code>.</li>
              </ol>
              <button className="btn primary" type="button" onClick={() => setView('settings')}>
                Open Settings
              </button>
            </section>
          ) : (
            <>
              {status && status.active_alarms.length > 0 && (
                <section className="banner crit alarm-banner" role="alert">
                  <AlertIcon size={20} />
                  <div>
                    <strong>{status.active_alarms.length} Active {status.active_alarms.length === 1 ? 'Alarm' : 'Alarms'}</strong>
                    <ul>
                      {status.active_alarms.map((a) => (
                        <li key={a.code}>
                          <code>{a.code}</code> — {a.message} <span className="muted">({formatRelative(a.since)})</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              )}

              <section className="stats-grid">
                <div className="card metric-card">
                  <div className="metric-top">
                    <span className="metric-label">Soil moisture</span>
                    <span className="metric-icon green"><DropletIcon size={17} /></span>
                  </div>
                  <strong className="metric-value tabular">
                    {latest ? `${latest.soil_pct.toFixed(1)}%` : '—'}
                  </strong>
                  <div className="gauge-track">
                    <div className="gauge-fill green" style={{ width: `${clampPct(latest?.soil_pct)}%` }} />
                  </div>
                  <span className="metric-sub tabular">
                    {lowThreshold !== undefined && highThreshold !== undefined
                      ? `Target ${lowThreshold}%–${highThreshold}%`
                      : 'Relative calibrated moisture'}
                  </span>
                </div>

                <div className="card metric-card">
                  <div className="metric-top">
                    <span className="metric-label">Temperature</span>
                    <span className="metric-icon orange"><ThermoIcon size={17} /></span>
                  </div>
                  <strong className="metric-value tabular">
                    {latest ? `${latest.t.toFixed(1)} °C` : '—'}
                  </strong>
                  <span className="metric-sub">
                    {latest ? `Node ${latest.node_id}` : 'Waiting for reading'}
                  </span>
                </div>

                <div className="card metric-card">
                  <div className="metric-top">
                    <span className="metric-label">Humidity</span>
                    <span className="metric-icon blue"><HumidityIcon size={17} /></span>
                  </div>
                  <strong className="metric-value tabular">
                    {latest ? `${latest.rh.toFixed(1)}%` : '—'}
                  </strong>
                  <div className="gauge-track">
                    <div className="gauge-fill blue" style={{ width: `${clampPct(latest?.rh)}%` }} />
                  </div>
                  <span className="metric-sub">Ambient air humidity</span>
                </div>

                <div className="card metric-card">
                  <div className="metric-top">
                    <span className="metric-label">Light</span>
                    <span className="metric-icon amber"><SunIcon size={17} /></span>
                  </div>
                  <strong className="metric-value tabular">
                    {latest ? `${latest.light_pct.toFixed(0)}%` : '—'}
                  </strong>
                  <div className="gauge-track">
                    <div className="gauge-fill amber" style={{ width: `${clampPct(latest?.light_pct)}%` }} />
                  </div>
                  <span className="metric-sub tabular">
                    {latest ? `Raw ADC ${latest.light_raw}` : 'Relative light level'}
                  </span>
                </div>

                <div className={`card metric-card ${pumpOn ? 'pump-active' : ''}`}>
                  <div className="metric-top">
                    <span className="metric-label">Pump state</span>
                    <span className={`metric-icon ${pumpOn ? 'green' : 'muted-bg'}`}><PumpIcon size={17} /></span>
                  </div>
                  <strong className="metric-value cap">{status?.edge.pump_state ?? 'unknown'}</strong>
                  <span className="metric-sub">
                    {pumpOn ? 'Actively watering' : 'Standby'}
                  </span>
                </div>

                <div className="card metric-card">
                  <div className="metric-top">
                    <span className="metric-label">Edge health</span>
                    <span className={`dot lg ${status?.edge.online ? 'ok pulse' : 'bad'}`} />
                  </div>
                  <strong className="metric-value tabular">{formatRelative(status?.edge.last_seen_at ?? null)}</strong>
                  <span className="metric-sub">
                    {status?.edge.db_up === false ? 'Edge DB degraded' : status?.edge.db_up === true ? 'Edge DB healthy' : 'Awaiting heartbeat'}
                  </span>
                </div>
              </section>

              <section className="section-head">
                <h2>Trends</h2>
                <div className="seg-nav">
                  {RANGES.map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={`seg-btn ${range === r ? 'active' : ''}`}
                      onClick={() => setRange(r)}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </section>

              <section className="charts-grid">
                <TrendChart
                  title="Soil moisture"
                  unit="%"
                  color="#16a34a"
                  range={range}
                  readings={readings}
                  valueOf={(r) => r.soil_pct}
                  fixedMin={0}
                  fixedMax={100}
                  thresholds={{ low: lowThreshold, high: highThreshold }}
                />
                <TrendChart
                  title="Temperature"
                  unit=" °C"
                  color="#ea580c"
                  range={range}
                  readings={readings}
                  valueOf={(r) => r.t}
                />
                <TrendChart
                  title="Humidity"
                  unit="%"
                  color="#2563eb"
                  range={range}
                  readings={readings}
                  valueOf={(r) => r.rh}
                  fixedMin={0}
                  fixedMax={100}
                />
              </section>

              <section className="two-col">
                <div className="card">
                  <div className="card-heading">
                    <div className="icon-badge green"><LeafIcon size={17} /></div>
                    <h2>Plant profile</h2>
                  </div>
                  {status?.plant_profile ? (
                    <dl className="kv">
                      <dt>Plant</dt><dd><strong>{status.plant_profile.name}</strong></dd>
                      <dt>Growth stage</dt><dd>{status.plant_profile.growth_stage || '—'}</dd>
                      <dt>Soil type</dt><dd>{status.plant_profile.soil_type || '—'}</dd>
                      <dt>Notes</dt><dd>{status.plant_profile.notes || '—'}</dd>
                    </dl>
                  ) : (
                    <p className="muted">No plant profile synced from the Pi yet.</p>
                  )}
                </div>

                <div className="card">
                  <div className="card-heading">
                    <div className="icon-badge blue"><SettingsIcon size={17} /></div>
                    <h2>Irrigation rules</h2>
                  </div>
                  {status?.settings ? (
                    <dl className="kv tabular">
                      <dt>Start threshold</dt><dd>{String(status.settings.low_threshold ?? '—')}%</dd>
                      <dt>Stop threshold</dt><dd>{String(status.settings.high_threshold ?? '—')}%</dd>
                      <dt>Max run</dt><dd>{String(status.settings.max_run_s ?? '—')} s</dd>
                      <dt>Daily limit</dt><dd>{String(status.settings.daily_max_s ?? '—')} s</dd>
                      <dt>Min interval</dt><dd>{String(status.settings.min_interval_s ?? '—')} s</dd>
                      <dt>Auto watering</dt>
                      <dd>
                        <span className={`pill tiny ${status.settings.auto_enabled ? 'ok' : 'warn'}`}>
                          {status.settings.auto_enabled ? 'Enabled' : 'Disabled'}
                        </span>
                      </dd>
                    </dl>
                  ) : (
                    <p className="muted">No settings synced from the Pi yet.</p>
                  )}
                </div>
              </section>

              <section className="card">
                <div className="card-heading">
                  <div className="icon-badge amber"><PumpIcon size={17} /></div>
                  <h2>Recent irrigation events</h2>
                </div>
                {events.length === 0 ? (
                  <p className="muted">No irrigation events recorded yet.</p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Started</th>
                          <th>Duration</th>
                          <th>Trigger</th>
                          <th>Result</th>
                          <th>Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {events.map((ev) => (
                          <tr key={ev.id}>
                            <td className="tabular">{new Date(ev.ts_start).toLocaleString()}</td>
                            <td className="tabular">{formatDuration(ev.ts_start, ev.ts_end)}</td>
                            <td>
                              <span className={`pill tiny ${ev.trigger === 'manual' ? 'info' : 'neutral'}`}>
                                {ev.trigger === 'manual' ? 'Manual' : 'Auto'}
                              </span>
                            </td>
                            <td>
                              <span className={`pill small ${ev.result === 'completed' || ev.result === 'running' ? 'ok' : 'warn'}`}>
                                {ev.result}
                              </span>
                            </td>
                            <td className="muted">{ev.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}

      {toastEl}
    </div>
  );
}
