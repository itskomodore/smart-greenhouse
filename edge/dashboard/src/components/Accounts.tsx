import { useEffect, useState, type FormEvent } from 'react';
import { api, type Role, type User } from '../lib/api.js';

const message = (err: unknown) => err instanceof Error ? err.message : 'Request failed';
const roles: Role[] = ['viewer', 'operator', 'admin'];

export function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.login(username, password);
      onLogin(result.user);
    } catch (err) {
      setError(message(err));
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <main className="content">
      <form className="card" onSubmit={submit}>
        <h1>Sign in</h1>
        <label>Username <input type="text" required autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label>Password <input required minLength={5} maxLength={128} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button className="btn" disabled={busy}>Sign in</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </main>
  );
}

export function ChangePassword({ required, onChanged }: { required: boolean; onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.password(current, next);
      onChanged();
    } catch (err) {
      setError(message(err));
    } finally {
      setCurrent('');
      setNext('');
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>Change password</h2>
      {required && <p>You must change your temporary password before continuing.</p>}
      <label>Current password <input required minLength={5} maxLength={128} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
      <label>New password <input required minLength={5} maxLength={128} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
      <button className="btn" disabled={busy}>Change password</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

export function Users({ currentId, onCurrentUser }: { currentId: string; onCurrentUser: (user: User) => void }) {
  const [users, setUsers] = useState<User[]>([]);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [password, setPassword] = useState('');
  const [resetId, setResetId] = useState<string | null>(null);
  const [reset, setReset] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let active = true;
    void api.users()
      .then(({ users: accounts }) => { if (active) setUsers(accounts); })
      .catch((err: unknown) => { if (active) setError(message(err)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function update(action: () => Promise<{ user: User }>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      const { user } = await action();
      setUsers((accounts) => accounts.some((account) => account.id === user.id)
        ? accounts.map((account) => account.id === user.id ? user : account)
        : [...accounts, user]);
      if (user.id === currentId) onCurrentUser(user);
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setPassword('');
    if (await update(() => api.createUser(username, role, password))) setUsername('');
  }

  async function resetPassword(event: FormEvent) {
    event.preventDefault();
    if (!resetId || busy) return;
    setReset('');
    if (await update(() => api.resetPassword(resetId, reset))) setResetId(null);
  }

  return (
    <section className="card">
      <h2>Users</h2>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={create}>
        <h3>Create user</h3>
        <label>Username <input type="text" required minLength={3} maxLength={32} autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label>
          Role
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roles.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Temporary password <input required minLength={5} maxLength={128} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button className="btn" disabled={busy}>Create user</button>
      </form>
      {users.map((user) => (
        <div className="card" key={user.id}>
          <strong>{user.username}</strong> {user.disabled ? '(disabled)' : ''}
          <label>
            Role
            <select
              aria-label={`Role for ${user.username}`}
              value={user.role}
              disabled={busy}
              onChange={(event) => {
                const selected = event.target.value as Role;
                void update(() => api.updateUser(user.id, { role: selected }));
              }}
            >
              {roles.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void update(() => api.updateUser(user.id, { disabled: !user.disabled }))}
          >
            {user.disabled ? 'Re-enable' : 'Disable'}
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => { setReset(''); setResetId(user.id); }}>
            Reset password
          </button>
          {resetId === user.id && (
            <form onSubmit={resetPassword}>
              <label>Temporary password <input required minLength={5} maxLength={128} type="password" autoComplete="new-password" value={reset} onChange={(e) => setReset(e.target.value)} /></label>
              <button className="btn" disabled={busy}>Set password</button>
              <button type="button" className="btn ghost" onClick={() => { setReset(''); setResetId(null); }}>
                Cancel
              </button>
            </form>
          )}
        </div>
      ))}
    </section>
  );
}
