import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlarmBanner } from './components/AlarmBanner.js';
import { Calibration } from './components/Calibration.js';
import { Cards } from './components/Cards.js';
import { Chart } from './components/Chart.js';
import { EventsList } from './components/EventsList.js';
import { IrrigationAdvice } from './components/IrrigationAdvice.js';
import { NetworkCard } from './components/NetworkCard.js';
import { PumpPanel } from './components/PumpPanel.js';
import { PlantProfile } from './components/PlantProfile.js';
import { SettingsForm } from './components/SettingsForm.js';
import { ChangePassword, Login, Users } from './components/Accounts.js';
import { api, ApiError, nextSession } from './lib/api.js';
import type { User } from './lib/api.js';
import { fmtAgo } from './lib/format.js';
import { LiveProvider, useLive, useTick } from './lib/live.js';

type Tab = 'dashboard' | 'settings' | 'calibrate' | 'users' | 'password';

const TABS: { id: Tab; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'settings', label: 'Settings' },
  { id: 'calibrate', label: 'Calibrate' },
  { id: 'users', label: 'Users' },
  { id: 'password', label: 'Password' },
];

function tabFromHash(): Tab {
  const hash = window.location.hash.slice(1);
  return TABS.find(({ id }) => id === hash)?.id ?? 'dashboard';
}

const LINK_LABEL = {
  connecting: 'Connecting…',
  live: 'Live',
  polling: 'Polling every 10 s',
  offline: 'Offline',
} as const;

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const loggingOut = useRef(false);

  function signOut() {
    nextSession();
    setUser(null);
  }

  function acceptUser(account: User) {
    nextSession();
    setError('');
    setUser(account);
  }

  useEffect(() => {
    let active = true;
    function lost() {
      if (active) signOut();
    }
    window.addEventListener('session-lost', lost);
    void api.session()
      .then(({ user: account }) => { if (active) acceptUser(account); })
      .catch((err: unknown) => {
        if (active && !(err instanceof ApiError && err.status === 401)) {
          setError(err instanceof Error ? err.message : 'Session check failed');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      window.removeEventListener('session-lost', lost);
    };
  }, []);

  async function logout() {
    if (loggingOut.current) return;
    loggingOut.current = true;
    try {
      await api.logout();
      signOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Logout failed');
    } finally {
      loggingOut.current = false;
    }
  }

  const alert = error ? <p className="error" role="alert">{error}</p> : null;
  if (loading) return <main className="content">Checking session…</main>;
  if (!user) return <>{alert}<Login onLogin={acceptUser} /></>;
  if (user.must_change_password) {
    return (
      <main className="content">
        {alert}
        <ChangePassword required onChanged={signOut} />
        <button className="btn ghost" onClick={() => void logout()}>Sign out</button>
      </main>
    );
  }
  return (
    <LiveProvider key={user.id}>
      <Dashboard
        user={user}
        error={alert}
        onLogout={() => void logout()}
        onChanged={signOut}
        onUserChange={(updated) => {
          if (updated.disabled || updated.must_change_password || updated.role !== user.role) signOut();
        }}
      />
    </LiveProvider>
  );
}

interface DashboardProps {
  user: User;
  error: ReactNode;
  onLogout: () => void;
  onChanged: () => void;
  onUserChange: (user: User) => void;
}

function Dashboard({ user, onLogout, onChanged, onUserChange, error }: DashboardProps) {
  const live = useLive();
  useTick(5000);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const admin = user.role === 'admin';
  const tabs = TABS.filter(({ id }) => id !== 'users' || admin);
  const visibleTab = tabs.some(({ id }) => id === tab) ? tab : 'dashboard';
  const lastOk = live.lastOkMs === null ? null : Math.floor((Date.now() - live.lastOkMs) / 1000);

  function go(id: Tab) {
    window.location.hash = id === 'dashboard' ? '' : id;
    setTab(id);
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>Greenhouse</h1>
          <span className={`link link-${live.mode}`} role="status" aria-live="polite">
            {LINK_LABEL[live.mode]}
            {lastOk !== null && live.mode !== 'live' ? ` · last ok ${fmtAgo(lastOk)}` : ''}
          </span>
          <span>{user.username} · {user.role}</span>
          <a className="btn ghost" href="/">Sprout</a>
          <button className="btn ghost" onClick={onLogout}>Sign out</button>
        </div>
        <nav aria-label="Sections" className="tabs">
          {tabs.map(({ id, label }) => (
            <button key={id} type="button" className="tab" aria-current={visibleTab === id ? 'page' : undefined} onClick={() => go(id)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <AlarmBanner />
      <main className="content">
        {error}
        {visibleTab === 'dashboard' && (
          <>
            <Cards />
            <IrrigationAdvice />
            <Chart />
            <div className="grid-2">
              <PumpPanel canWrite={user.role !== 'viewer'} />
              <EventsList />
            </div>
            <NetworkCard />
          </>
        )}
        {visibleTab === 'settings' && <><PlantProfile canWrite={admin} /><SettingsForm canWrite={admin} /></>}
        {visibleTab === 'calibrate' && <Calibration canWrite={admin} />}
        {visibleTab === 'users' && <Users currentId={user.id} onCurrentUser={onUserChange} />}
        {visibleTab === 'password' && <ChangePassword required={false} onChanged={onChanged} />}
      </main>
    </div>
  );
}
