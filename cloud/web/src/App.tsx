import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  cloudApi,
  type AuthUser,
  type EdgeOverview,
  type HistoryResponse,
  type MetricKey,
  type SiteStats,
} from './api.js';
import { SettingsView } from './SettingsView.js';
import { TrendChart } from './TrendChart.js';

const FIELDS: { key: MetricKey; label: string; unit: string }[] = [
  { key: 'soil_pct', label: 'Soil moisture', unit: '%' },
  { key: 't', label: 'Temperature', unit: '°C' },
  { key: 'rh', label: 'Humidity', unit: '%' },
  { key: 'light_pct', label: 'Light', unit: '%' },
];

const fmtDate = (t: string) =>
  new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtVal = (n: number | null | undefined) => (n == null ? '—' : Number(n.toFixed(1)).toString());

function SprigLogo() {
  return (
    <svg viewBox="0 0 42 42" aria-hidden="true">
      <path
        d="M20 36V21C7 23 4 13 4 9q15-1 16 12C21 8 31 5 38 6c1 8-4 18-18 15M9 36h22"
        stroke="currentColor"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function App() {
  const [auth, setAuth] = useState<'loading' | 'setup' | 'signed-out' | 'signed-in'>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [busy, setBusy] = useState(false);

  const [view, setView] = useState<'overview' | 'settings' | 'fleet' | 'analytics' | 'health'>('fleet');
  const [stats, setStats] = useState<SiteStats[]>([]);
  const revision = useRef(0);
  const [edges, setEdges] = useState<EdgeOverview[]>([]);
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>('');
  const [selectedNode, setSelectedNode] = useState<string>('');
  const [metric, setMetric] = useState<MetricKey>('soil_pct');
  const [hours, setHours] = useState<number>(24);
  const [detail, setDetail] = useState<HistoryResponse | null>(null);
  const [error, setError] = useState('');

  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((kind: 'ok' | 'error', message: string) => {
    setToast({ kind, message });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    void cloudApi.session()
      .then((res) => {
        if (res.setup_required) setAuth('setup');
        else if (res.authenticated && res.user) {
          setUser(res.user);
          setAuth('signed-in');
        } else {
          setUser(null);
          setAuth('signed-out');
        }
      })
      .catch(() => setAuth('signed-out'));
  }, []);

  const loadEdges = useCallback(async (ticket = revision.current) => {
    const res = await cloudApi.edges();
    if (ticket !== revision.current) return [];
    setEdges(res.edges);
    setNowMs(res.now);
    setSelectedEdgeId((prev) => {
      if (prev && res.edges.some((e) => e.id === prev)) return prev;
      return res.edges[0]?.id ?? '';
    });
    return res.edges;
  }, []);

  const activeEdge = edges.find((e) => e.id === selectedEdgeId) ?? edges[0] ?? null;

  useEffect(() => {
    if (!activeEdge) {
      setSelectedNode('');
      return;
    }
    setSelectedNode((prev) => {
      if (prev && activeEdge.nodes.some((n) => n.node_id === prev)) return prev;
      return activeEdge.nodes[0]?.node_id ?? '';
    });
  }, [activeEdge]);

  const refresh = useCallback(async () => {
    if (auth !== 'signed-in') return;
    const ticket = ++revision.current;
    try {
      setError('');
      const list = await loadEdges(ticket);
      if (ticket !== revision.current) return;
      if (view === 'analytics') {
        const result = await cloudApi.analytics(hours);
        if (ticket === revision.current) setStats(result.sites);
      }
      const targetEdge = list.find((e) => e.id === selectedEdgeId) ?? list[0] ?? null;
      if (targetEdge && view === 'overview') {
        const targetNode = targetEdge.nodes.some((n) => n.node_id === selectedNode)
          ? selectedNode
          : (targetEdge.nodes[0]?.node_id ?? '');
        const hist = await cloudApi.history(targetEdge.id, targetNode, hours);
        if (ticket !== revision.current) return;
        setDetail(hist);
        setNowMs(hist.now);
      }
    } catch (err) {
      if (ticket !== revision.current) return;
      if ((err as { status?: number }).status === 401) {
        setEdges([]);
        setDetail(null);
        setStats([]);
        setUser(null);
        setAuth('signed-out');
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to reach server');
    }
  }, [auth, loadEdges, selectedEdgeId, selectedNode, hours, view]);

  useEffect(() => {
    if (auth !== 'signed-in') return;
    setDetail(null);
    setStats([]);
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => {
      revision.current++;
      window.clearInterval(timer);
    };
  }, [auth, refresh]);

  async function onSetup(e: FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setAuthError('Password must be at least 8 characters.');
    if (password !== confirmPassword) return setAuthError('Passwords do not match.');
    setBusy(true);
    setAuthError('');
    try {
      const res = await cloudApi.setup(username.trim().toLowerCase(), password);
      setUser(res.user);
      setUsername('');
      setPassword('');
      setConfirmPassword('');
      setAuth('signed-in');
      setView('settings');
      showToast('ok', 'Admin account created.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  }

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setAuthError('');
    try {
      const res = await cloudApi.login(username.trim().toLowerCase(), password);
      setUser(res.user);
      setPassword('');
      setAuth('signed-in');
      setView('fleet');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not sign in. Check your username and password.');
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    revision.current++;
    await cloudApi.logout().catch(() => undefined);
    setUser(null);
    setAuth('signed-out');
    setEdges([]);
    setDetail(null);
    setView('fleet');
  }

  if (auth === 'loading') {
    return (
      <div className="loading">
        <SprigLogo />
        <p className="label">Sprout Cloud</p>
      </div>
    );
  }

  if (auth === 'setup' || auth === 'signed-out') {
    const isSetup = auth === 'setup';
    return (
      <form className="login-card" onSubmit={(e) => void (isSetup ? onSetup(e) : onLogin(e))}>
        <SprigLogo />
        <p className="label">Sprout Cloud</p>
        <h1>{isSetup ? 'Create admin.' : 'Welcome back.'}</h1>
        <label htmlFor="auth-user">Username</label>
        <input
          id="auth-user"
          type="text"
          placeholder={isSetup ? 'admin' : 'username'}
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
        />
        <label htmlFor="auth-pw">Password</label>
        <input
          id="auth-pw"
          type="password"
          autoComplete={isSetup ? 'new-password' : 'current-password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={isSetup ? 8 : 1}
          required
        />
        {isSetup && (
          <>
            <label htmlFor="auth-pw2">Confirm password</label>
            <input
              id="auth-pw2"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
            />
          </>
        )}
        <button className="btn-pine" type="submit" disabled={busy}>
          {busy ? (isSetup ? 'Creating…' : 'Signing in…') : (isSetup ? 'Create account ↗' : 'Open dashboard ↗')}
        </button>
        {authError && <p role="alert" className="warn auth-error">{authError}</p>}
      </form>
    );
  }

  const activeField = FIELDS.find((f) => f.key === metric) ?? FIELDS[0]!;
  const sample = activeEdge?.nodes.find((n) => n.node_id === selectedNode) ?? null;
  const s = activeEdge?.status ?? null;
  const stale = Boolean(sample && s && nowMs - Date.parse(sample.ts) > s.stale_s * 1000);

  return (
    <div className="shell">
      <aside>
        <div className="brand">
          <SprigLogo />
          <span>sprout</span>
          <small>Cloud</small>
        </div>

        <p className="label">Greenhouses</p>
        <nav>
          {(['fleet','analytics','health'] as const).map(key => (
            <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
              {pageNames[key]}
            </button>
          ))}
          {edges.map((e) => (
            <button
              key={e.id}
              type="button"
              aria-pressed={view === 'overview' && activeEdge?.id === e.id}
              onClick={() => { setSelectedEdgeId(e.id); setView('overview'); }}
            >
              {e.name}
            </button>
          ))}
          <button
            type="button"
            className="nav-settings"
            aria-pressed={view === 'settings'}
            onClick={() => setView('settings')}
          >
            Settings
          </button>
        </nav>

        <footer>
          <p>{user?.username} · {user?.role === 'admin' ? 'Admin' : 'Read-only'}</p>
          <button type="button" onClick={() => void onLogout()}>Sign out ↗</button>
        </footer>
      </aside>

      <main>
        <header>
          <span className="label">Fleet / {pageNames[view]}</span>
          <button type="button" onClick={() => void refresh()}>↻ &nbsp; Refresh</button>
        </header>

        {error && <p className="warn" role="alert" style={{ marginTop: 14 }}>{error}</p>}

        {view === 'settings' && user ? (
          <>
            <h1>Settings</h1>
            <SettingsView currentUser={user} edges={edges} onEdgesChanged={async () => { await loadEdges(); }} onToast={showToast} />
          </>
        ) : view !== 'overview' && view !== 'settings' && activeEdge ? (
          <Fleet view={view} edges={edges} now={nowMs} stats={stats} hours={hours} setHours={setHours}
            open={id => { setSelectedEdgeId(id); setView('overview'); window.scrollTo(0,0); }} />
        ) : !activeEdge ? (
          <div className="empty-state">
            <h1>No greenhouses yet</h1>
            <p className="muted">Open Settings to register your Raspberry Pi and copy its <code>CLOUD_TOKEN</code> snippet.</p>
            <button className="btn-pine" type="button" onClick={() => setView('settings')}>Open Settings</button>
          </div>
        ) : (
          <>
            <h1>{activeEdge.name}</h1>
            <div className="sync">
              {activeEdge.last_sync
                ? `${activeEdge.online ? 'Connected' : 'Offline · last known data'} · Last sync ${fmtDate(activeEdge.last_sync)}`
                : 'Waiting for first sync from edge…'}
            </div>

            {s && (
              <section className="strip">
                <b>Pump &nbsp;·&nbsp; {s.pump.toUpperCase()}</b>
                <b>Automatic &nbsp;·&nbsp; {s.auto ? 'On' : 'Off'}</b>
                <b>Soil thresholds &nbsp;·&nbsp; {s.low}–{s.high}%</b>
                <b>Edge DB &nbsp;·&nbsp; {s.db ? 'Online' : 'Unavailable'}</b>
              </section>
            )}

            <div className="heading">
              <h2>Sensor readings</h2>
              {activeEdge.nodes.length > 0 && (
                <select value={selectedNode} onChange={(e) => setSelectedNode(e.target.value)} aria-label="Sensor node">
                  {activeEdge.nodes.map((n) => (
                    <option key={n.node_id} value={n.node_id}>{n.node_id}</option>
                  ))}
                </select>
              )}
            </div>

            <div className={`sample ${stale ? 'warn' : ''}`}>
              {sample
                ? `${stale ? 'Stale · ' : 'Measured '}${fmtDate(sample.ts)}`
                : 'Waiting for the first sensor report.'}
            </div>

            <section className="metrics">
              {FIELDS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={metric === f.key}
                  onClick={() => setMetric(f.key)}
                >
                  <span>{f.label}</span>
                  <strong>
                    {fmtVal(sample?.[f.key])}
                    <small> {f.unit}</small>
                  </strong>
                </button>
              ))}
            </section>

            <section className="panel">
              <div className="heading">
                <h2>{activeField.label} trend</h2>
                <select value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="Time range">
                  <option value={6}>Last 6 hours</option>
                  <option value={24}>Last 24 hours</option>
                  <option value={168}>Last 7 days</option>
                  <option value={720}>Last 30 days</option>
                </select>
              </div>
              <TrendChart
                metric={metric}
                label={activeField.label}
                unit={activeField.unit}
                hours={hours}
                now={nowMs}
                rows={detail?.readings ?? []}
                runs={detail?.runs ?? []}
                thresholds={s ? { low: s.low, high: s.high } : undefined}
              />
              {detail && <p className="run-key">● Shared pump sessions · {detail.runs.reduce((n,r) => n + r.n, 0)}
                {detail.runs.length > 0 && ' · Latest interval ' + fmtDate(detail.runs.at(-1)!.ts)}
              </p>}
            </section>

            <div className="bottom">
              <section className="panel">
                <h2>Irrigation history</h2>
                <div className="scroll-list">
                  {!detail || detail.watering.length === 0 ? (
                    <p className="muted" style={{ marginTop: 12 }}>No irrigation sessions recorded.</p>
                  ) : (
                    detail.watering.map((w) => (
                      <div className="entry" key={`${w.session_id}-${w.ts_start}`}>
                        <div>
                          <strong>{w.trigger_type} · {w.result}</strong>
                          <small>{fmtDate(w.ts_start)}{w.ts_end ? ` → ${fmtDate(w.ts_end)}` : ''}</small>
                        </div>
                        <small>{w.reason}</small>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <section className="panel">
                <h2>Active alerts</h2>
                <div className="scroll-list" style={{ marginBottom: 20 }}>
                  {!s || s.alarms.length === 0 ? (
                    <p className="muted" style={{ marginTop: 12 }}>No active alerts.</p>
                  ) : (
                    s.alarms.map((a) => (
                      <div className="entry" key={`${a.code}-${a.since}`}>
                        <div>
                          <strong className="warn">{a.code}</strong>
                          <small>{a.message}</small>
                        </div>
                        <small>{fmtDate(a.since)}</small>
                      </div>
                    ))
                  )}
                </div>

                <h2>Recent alerts</h2>
                <div className="scroll-list">
                  {!detail || detail.alerts.length === 0 ? (
                    <p className="muted" style={{ marginTop: 12 }}>No alert history.</p>
                  ) : (
                    detail.alerts.map((a) => (
                      <div className="entry" key={`${a.code}-${a.since}`}>
                        <div>
                          <strong>{a.code}</strong> <span className={`chip ${a.cleared_at ? 'ok' : 'bad'}`}>{a.cleared_at ? 'Cleared' : a.severity}</span>
                          <small>{a.message}</small>
                        </div>
                        <small>{fmtDate(a.since)}</small>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          </>
        )}
      </main>

      {toast && (
        <div className={`toast ${toast.kind}`} role="status">
          {toast.message}
        </div>
      )}
    </div>
  );
}

const pageNames = { fleet: 'Overview', analytics: 'Analytics', health: 'System health', settings: 'Settings', overview: 'Site details' };

function Fleet({ view, edges, now, stats, hours, setHours, open }: {
  view: 'fleet' | 'analytics' | 'health';
  edges: EdgeOverview[];
  now: number;
  stats: SiteStats[];
  hours: number;
  setHours: (hours: number) => void;
  open: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const online = edges.filter(e => e.online).length;
  const alerts = edges.reduce((sum, e) => sum + (e.status?.alarms.length ?? 0), 0);
  const visible = edges.filter(e => {
    if (!(e.name + ' ' + e.id).toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (filter === 'alerts') return !!e.status?.alarms.length;
    return !filter || (filter === 'online' ? e.online : !e.online);
  });
  const byEdge = new Map(stats.map(row => [row.edge_id, row]));
  return <>
    <h1>{view === 'fleet' ? 'Greenhouses' : pageNames[view]}</h1>
    <div className="metrics">
      {Object.entries({ Sites: edges.length, Online: online, Offline: edges.length - online, Alerts: alerts }).map(([name, count]) =>
        <div className="panel" key={name}>{name}<strong>{count}</strong></div>
      )}
    </div>
    <div className="heading fleet-controls">
      <input type="search" aria-label="Search greenhouses" placeholder="Search name or ID" value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="Filter sites" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">All statuses</option><option value="online">Online</option>
        <option value="offline">Offline</option><option value="alerts">Alerts</option>
      </select>
      {view === 'analytics' && <select aria-label="Comparison period" value={hours} onChange={e => setHours(Number(e.target.value))}>
        <option value={6}>Last 6 hours</option><option value={24}>Last 24 hours</option>
        <option value={168}>Last 7 days</option><option value={720}>Last 30 days</option>
      </select>}
    </div>
    <p className="muted">{view === 'analytics' ? 'Sample averages across all nodes · Sessions and alerts started in this period.' : 'Last reported status · Select a greenhouse for sensor trends and watering history.'}</p>
    <div className="site-grid">
      {!visible.length && <p>No matching greenhouses.</p>}
      {visible.map(e => {
        const s = e.status;
        const row = byEdge.get(e.id);
        const fresh = e.nodes.filter(n => s && now - Date.parse(n.ts) <= s.stale_s * 1000);
        const soil = fresh.flatMap(n => n.soil_pct == null ? [] : [n.soil_pct]);
        const facts = view === 'analytics' ? [
          ...FIELDS.map(f => [f.label, row?.[f.key] == null ? '—' : fmtVal(row[f.key]) + f.unit]),
          ['Sessions',row?.runs],['Alerts',row?.alerts],['Samples',row?.samples],
        ] : [
          ['Fresh nodes',fresh.length + ' / ' + e.nodes.length],['Pump',s?.pump.toUpperCase()],
          ['Driest soil',soil.length ? fmtVal(Math.min(...soil)) + '%' : '—'],['Alerts',s?.alarms.length],
          ...(view === 'health' ? [['Database',s && (s.db ? 'Online' : 'Unavailable')],['Automation',s && (s.auto ? 'On' : 'Off')],['Stale after',s && s.stale_s + ' s']] : []),
        ];
        return <button key={e.id} className="panel site-card" onClick={() => open(e.id)}>
          <span className="heading"><strong>{e.name}</strong><span className={e.online ? 'online' : 'warn'}>{e.online ? 'Online' : 'Offline'}</span></span>
          <span className="site-facts">{facts.map(([key, value]) => <span key={key}>{key}<b>{value ?? '—'}</b></span>)}</span>
          <small>{e.last_sync ? 'Last sync · ' + fmtDate(e.last_sync) : 'Waiting for first sync'} ↗</small>
        </button>;
      })}
    </div>
  </>;
}
