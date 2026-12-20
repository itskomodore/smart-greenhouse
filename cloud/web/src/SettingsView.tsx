import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { cloudApi, type AdminUser, type AppSettings, type AuthUser, type EdgeOverview } from './api.js';

interface SettingsViewProps {
  currentUser: AuthUser;
  edges: EdgeOverview[];
  onEdgesChanged: () => Promise<void>;
  onToast: (kind: 'ok' | 'error', message: string) => void;
}

const fmtRelative = (iso: string | null) => {
  if (!iso) return 'Never';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

export function SettingsView({ currentUser, edges, onEdgesChanged, onToast }: SettingsViewProps) {
  const [busy, setBusy] = useState(false);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [offlineMin, setOfflineMin] = useState(5);

  const [newEdgeId, setNewEdgeId] = useState('greenhouse-1');
  const [newEdgeName, setNewEdgeName] = useState('Main Greenhouse');
  const [provisioned, setProvisioned] = useState<{ id: string; name: string; apiKey: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmDeleteEdge, setConfirmDeleteEdge] = useState<string | null>(null);

  const [currentPw, setCurrentPw] = useState('');
  const [nextPw, setNextPw] = useState('');
  const [nextPwConfirm, setNextPwConfirm] = useState('');

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newUserPw, setNewUserPw] = useState('');
  const [newUserRole, setNewUserRole] = useState<'user' | 'admin'>('user');
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    const cfg = await cloudApi.getSettings();
    setAppSettings(cfg);
    setTgEnabled(cfg.telegram_enabled);
    setTgChatId(cfg.telegram_chat_id);
    setOfflineMin(cfg.offline_threshold_min);
    setTgBotToken('');
  }, []);

  const loadUsers = useCallback(async () => {
    if (currentUser.role !== 'admin') return;
    const data = await cloudApi.users();
    setUsers(data.users);
  }, [currentUser.role]);

  useEffect(() => {
    void loadSettings().catch((err: unknown) => {
      onToast('error', err instanceof Error ? err.message : 'Could not load settings');
    });
    void loadUsers().catch(() => undefined);
  }, [loadSettings, loadUsers, onToast]);

  async function onSaveSettings(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await cloudApi.updateSettings({
        telegram_enabled: tgEnabled,
        telegram_chat_id: tgChatId,
        offline_threshold_min: Number(offlineMin),
        ...(tgBotToken.trim() ? { telegram_bot_token: tgBotToken.trim() } : {}),
      });
      setAppSettings(saved);
      setTgBotToken('');
      onToast('ok', 'Alert settings saved.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setBusy(false);
    }
  }

  async function onClearToken() {
    setBusy(true);
    try {
      const saved = await cloudApi.updateSettings({ telegram_bot_token: '' });
      setAppSettings(saved);
      onToast('ok', 'Telegram bot token cleared.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to clear token');
    } finally {
      setBusy(false);
    }
  }

  async function onTestTelegram() {
    setBusy(true);
    try {
      await cloudApi.testTelegram();
      onToast('ok', 'Test alert sent to Telegram.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to send test alert');
    } finally {
      setBusy(false);
    }
  }

  async function onProvisionEdge(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProvisioned(null);
    setCopied(false);
    try {
      const res = await cloudApi.provisionEdge(newEdgeId.trim(), newEdgeName.trim());
      setProvisioned({ id: res.edge.id, name: res.edge.name, apiKey: res.api_key });
      await onEdgesChanged();
      onToast('ok', `Token generated for ${res.edge.name}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to provision greenhouse');
    } finally {
      setBusy(false);
    }
  }

  const envSnippet = provisioned
    ? `CLOUD_ENABLED=true\nCLOUD_URL=${window.location.origin}\nCLOUD_EDGE_ID=${provisioned.id}\nCLOUD_TOKEN=${provisioned.apiKey}`
    : '';

  async function onCopySnippet() {
    if (!envSnippet) return;
    try {
      await navigator.clipboard.writeText(envSnippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      onToast('ok', 'Copied edge.env snippet.');
    } catch {
      onToast('error', 'Could not copy automatically — select and copy manually.');
    }
  }

  async function onDeleteEdge(edgeId: string) {
    setBusy(true);
    try {
      await cloudApi.deleteEdge(edgeId);
      if (provisioned?.id === edgeId) setProvisioned(null);
      setConfirmDeleteEdge(null);
      await onEdgesChanged();
      onToast('ok', `Deleted ${edgeId}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to delete greenhouse');
    } finally {
      setBusy(false);
    }
  }

  async function onChangePassword(e: FormEvent) {
    e.preventDefault();
    if (nextPw.length < 8) return onToast('error', 'New password must be at least 8 characters.');
    if (nextPw !== nextPwConfirm) return onToast('error', 'Passwords do not match.');
    setBusy(true);
    try {
      await cloudApi.changePassword(currentPw, nextPw);
      setCurrentPw('');
      setNextPw('');
      setNextPwConfirm('');
      onToast('ok', 'Password updated.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setBusy(false);
    }
  }

  async function onCreateUser(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await cloudApi.createUser(newUsername.trim().toLowerCase(), newUserPw, newUserRole);
      setNewUsername('');
      setNewUserPw('');
      setNewUserRole('user');
      await loadUsers();
      onToast('ok', 'Account created.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to create account');
    } finally {
      setBusy(false);
    }
  }

  async function onToggleUser(u: AdminUser) {
    setBusy(true);
    try {
      await cloudApi.updateUser(u.id, { disabled: !u.disabled });
      await loadUsers();
      onToast('ok', `${u.username} ${u.disabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update account');
    } finally {
      setBusy(false);
    }
  }

  async function onDeleteUser(u: AdminUser) {
    setBusy(true);
    try {
      await cloudApi.deleteUser(u.id);
      setConfirmDeleteUser(null);
      await loadUsers();
      onToast('ok', `Deleted ${u.username}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to delete account');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-stack">
      <section className="panel">
        <h2>Telegram alerts</h2>
        <p className="sub">Per-user notifications for alarms and offline/online status (checked every 5 minutes).</p>
        <form className="form" onSubmit={(e) => void onSaveSettings(e)}>
          <label className="switch-row">
            <span>Enable Telegram alerts</span>
            <input
              type="checkbox"
              className="switch-input"
              checked={tgEnabled}
              onChange={(e) => setTgEnabled(e.target.checked)}
            />
            <span className="switch-track" aria-hidden="true" />
          </label>
          <div className="field">
            <label htmlFor="tg-token">
              Bot token {appSettings?.telegram_bot_token_configured && <span className="chip ok">Saved</span>}
            </label>
            <input
              id="tg-token"
              type="password"
              placeholder={appSettings?.telegram_bot_token_configured ? 'Leave blank to keep saved token' : '123456:ABC-DEF...'}
              value={tgBotToken}
              onChange={(e) => setTgBotToken(e.target.value)}
              autoComplete="off"
            />
            <small className="hint">Create a bot via @BotFather.</small>
          </div>
          <div className="row-2">
            <div className="field">
              <label htmlFor="tg-chat">Chat ID</label>
              <input id="tg-chat" type="text" placeholder="987654321" value={tgChatId} onChange={(e) => setTgChatId(e.target.value)} />
              <small className="hint">Find yours via @userinfobot.</small>
            </div>
            <div className="field">
              <label htmlFor="offline-min">Offline threshold (min)</label>
              <input id="offline-min" type="number" min={1} max={1440} value={offlineMin} onChange={(e) => setOfflineMin(Number(e.target.value))} required />
            </div>
          </div>
          <div className="actions">
            <button className="btn-pine" type="submit" disabled={busy}>Save settings</button>
            <button type="button" disabled={busy} onClick={() => void onTestTelegram()}>Send test alert</button>
            {appSettings?.telegram_bot_token_configured && (
              <button type="button" className="warn" disabled={busy} onClick={() => void onClearToken()}>Clear token</button>
            )}
          </div>
        </form>
      </section>

      <section className="panel">
        <h2>Greenhouses</h2>
        <p className="sub">Register a Raspberry Pi edge or rotate its bearer token. Compatible with <code>CLOUD_TOKEN</code> on main.</p>
        <form className="form" onSubmit={(e) => void onProvisionEdge(e)}>
          <div className="row-2">
            <div className="field">
              <label htmlFor="edge-id">Edge ID</label>
              <input id="edge-id" type="text" pattern="[A-Za-z0-9_-]{1,64}" value={newEdgeId} onChange={(e) => setNewEdgeId(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="edge-name">Display name</label>
              <input id="edge-name" type="text" value={newEdgeName} onChange={(e) => setNewEdgeName(e.target.value)} required />
            </div>
          </div>
          <div className="actions">
            <button className="btn-pine" type="submit" disabled={busy}>Add / rotate token</button>
          </div>
        </form>

        {provisioned && (
          <div className="snippet">
            <div className="snippet-head">
              <span>Copy into <code>/etc/greenhouse/edge.env</code> on the Pi (shown once)</span>
              <button type="button" onClick={() => void onCopySnippet()}>{copied ? 'Copied ✓' : 'Copy'}</button>
            </div>
            <pre>{envSnippet}</pre>
          </div>
        )}

        {edges.length > 0 && (
          <div className="list">
            {edges.map((edge) => (
              <div className="entry" key={edge.id}>
                <div>
                  <strong>{edge.name}</strong> <span className="muted">({edge.id})</span>
                  <small>{edge.online ? 'Connected' : 'Offline'} · Last sync {fmtRelative(edge.last_sync)}</small>
                </div>
                {confirmDeleteEdge === edge.id ? (
                  <div className="actions">
                    <button type="button" className="btn-danger" disabled={busy} onClick={() => void onDeleteEdge(edge.id)}>Confirm delete</button>
                    <button type="button" onClick={() => setConfirmDeleteEdge(null)}>Cancel</button>
                  </div>
                ) : (
                  <button type="button" className="warn" disabled={busy} onClick={() => setConfirmDeleteEdge(edge.id)}>Delete</button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Password</h2>
        <form className="form" onSubmit={(e) => void onChangePassword(e)}>
          <div className="field">
            <label htmlFor="pw-cur">Current password</label>
            <input id="pw-cur" type="password" value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} required />
          </div>
          <div className="row-2">
            <div className="field">
              <label htmlFor="pw-new">New password</label>
              <input id="pw-new" type="password" value={nextPw} onChange={(e) => setNextPw(e.target.value)} required minLength={8} />
            </div>
            <div className="field">
              <label htmlFor="pw-confirm">Confirm new password</label>
              <input id="pw-confirm" type="password" value={nextPwConfirm} onChange={(e) => setNextPwConfirm(e.target.value)} required minLength={8} />
            </div>
          </div>
          <div className="actions">
            <button className="btn-pine" type="submit" disabled={busy}>Update password</button>
          </div>
        </form>
      </section>

      {currentUser.role === 'admin' && (
        <section className="panel">
          <h2>Accounts</h2>
          <p className="sub">Admin-only account management. Each user sees only their own greenhouses and Telegram alerts.</p>
          <form className="form" onSubmit={(e) => void onCreateUser(e)}>
            <div className="row-2">
              <div className="field">
                <label htmlFor="u-name">Username</label>
                <input id="u-name" type="text" pattern="[a-z0-9][a-z0-9._-]{1,31}" placeholder="alice" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="u-pw">Temporary password</label>
                <input id="u-pw" type="password" placeholder="Min 8 characters" value={newUserPw} onChange={(e) => setNewUserPw(e.target.value)} required minLength={8} />
              </div>
            </div>
            <div className="actions">
              <select value={newUserRole} onChange={(e) => setNewUserRole(e.target.value === 'admin' ? 'admin' : 'user')} aria-label="Role">
                <option value="user">User</option>
                <option value="admin">Admin</option>
              </select>
              <button className="btn-pine" type="submit" disabled={busy}>Create account</button>
            </div>
          </form>

          {users.length > 0 && (
            <div className="list">
              {users.map((u) => {
                const isSelf = u.id === currentUser.id;
                return (
                  <div className="entry" key={u.id}>
                    <div>
                      <strong>{u.username}</strong>{' '}
                      <span className="chip">{u.role}</span>{' '}
                      <span className={`chip ${u.disabled ? 'bad' : 'ok'}`}>{u.disabled ? 'Disabled' : 'Active'}</span>
                      <small>{u.edges_count} {u.edges_count === 1 ? 'greenhouse' : 'greenhouses'}</small>
                    </div>
                    {isSelf ? (
                      <span className="muted">You</span>
                    ) : confirmDeleteUser === u.id ? (
                      <div className="actions">
                        <button type="button" className="btn-danger" disabled={busy} onClick={() => void onDeleteUser(u)}>Confirm delete</button>
                        <button type="button" onClick={() => setConfirmDeleteUser(null)}>Cancel</button>
                      </div>
                    ) : (
                      <div className="actions">
                        <button type="button" disabled={busy} onClick={() => void onToggleUser(u)}>{u.disabled ? 'Enable' : 'Disable'}</button>
                        <button type="button" className="warn" disabled={busy} onClick={() => setConfirmDeleteUser(u.id)}>Delete</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
