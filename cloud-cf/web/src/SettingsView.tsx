import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { cloudApi, type AdminUser, type AppSettings, type AuthUser, type EdgeSummary } from './api.js';
import { BellIcon, CheckIcon, CopyIcon, EyeIcon, EyeOffIcon, LeafIcon, TrashIcon, UsersIcon } from './icons.js';

interface SettingsViewProps {
  currentUser: AuthUser;
  edges: EdgeSummary[];
  onEdgesChanged: () => Promise<void>;
  onToast: (kind: 'ok' | 'error', message: string) => void;
}

function formatRelative(iso: string | null): string {
  if (!iso) return 'Never';
  const diffS = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (diffS < 60) return `${diffS}s ago`;
  if (diffS < 3600) return `${Math.floor(diffS / 60)}m ago`;
  if (diffS < 86400) return `${Math.floor(diffS / 3600)}h ago`;
  return `${Math.floor(diffS / 86400)}d ago`;
}

export function SettingsView({ currentUser, edges, onEdgesChanged, onToast }: SettingsViewProps) {
  const [busy, setBusy] = useState(false);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [offlineMin, setOfflineMin] = useState(5);
  const [showToken, setShowToken] = useState(false);

  const [newEdgeId, setNewEdgeId] = useState('greenhouse-1');
  const [newEdgeName, setNewEdgeName] = useState('Main Greenhouse');
  const [provisioned, setProvisioned] = useState<{ id: string; name: string; apiKey: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [currentPw, setCurrentPw] = useState('');
  const [nextPw, setNextPw] = useState('');
  const [nextPwConfirm, setNextPwConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newUserPw, setNewUserPw] = useState('');
  const [newUserRole, setNewUserRole] = useState<'user' | 'admin'>('user');
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);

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

  async function onClearBotToken() {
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
      onToast('error', err instanceof Error ? err.message : 'Failed to provision edge');
    } finally {
      setBusy(false);
    }
  }

  async function onCopyEnvSnippet() {
    if (!provisioned) return;
    const text = `CLOUD_ENABLED=true\nCLOUD_URL=${window.location.origin}\nCLOUD_EDGE_ID=${provisioned.id}\nCLOUD_API_KEY=${provisioned.apiKey}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      onToast('ok', 'Copied edge.env snippet to clipboard.');
    } catch {
      onToast('error', 'Could not copy automatically — select and copy manually.');
    }
  }

  async function onDeleteEdge(edgeId: string) {
    setBusy(true);
    try {
      await cloudApi.deleteEdge(edgeId);
      if (provisioned?.id === edgeId) setProvisioned(null);
      setConfirmDeleteId(null);
      await onEdgesChanged();
      onToast('ok', `Deleted ${edgeId}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to delete edge');
    } finally {
      setBusy(false);
    }
  }

  async function onChangePassword(e: FormEvent) {
    e.preventDefault();
    if (nextPw.length < 8) {
      onToast('error', 'New password must be at least 8 characters.');
      return;
    }
    if (nextPw !== nextPwConfirm) {
      onToast('error', 'New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await cloudApi.changePassword(currentPw, nextPw);
      setCurrentPw('');
      setNextPw('');
      setNextPwConfirm('');
      onToast('ok', 'Dashboard password updated.');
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

  async function onToggleUserDisabled(user: AdminUser) {
    setBusy(true);
    try {
      await cloudApi.updateUser(user.id, { disabled: !user.disabled });
      await loadUsers();
      onToast('ok', `${user.username} ${user.disabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update account');
    } finally {
      setBusy(false);
    }
  }

  async function onDeleteUser(userId: string, username: string) {
    setBusy(true);
    try {
      await cloudApi.deleteUser(userId);
      setConfirmDeleteUserId(null);
      await loadUsers();
      onToast('ok', `Deleted account ${username}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to delete account');
    } finally {
      setBusy(false);
    }
  }

  const envSnippet = provisioned
    ? `CLOUD_ENABLED=true\nCLOUD_URL=${window.location.origin}\nCLOUD_EDGE_ID=${provisioned.id}\nCLOUD_API_KEY=${provisioned.apiKey}`
    : '';

  return (
    <div className="settings-stack">
      <section className="card settings-card">
        <div className="card-heading">
          <div className="icon-badge blue"><BellIcon size={18} /></div>
          <div>
            <h2>Telegram alerts</h2>
            <p className="muted small">Get notified when alarms trigger, clear, or a greenhouse goes offline.</p>
          </div>
        </div>

        <form className="form-grid" onSubmit={(e) => void onSaveSettings(e)}>
          <label className="switch-row">
            <span className="switch-copy">
              <strong>Enable Telegram notifications</strong>
              <span className="muted small">Stored securely in D1 and checked every 5 minutes</span>
            </span>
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
              Bot token
              {appSettings?.telegram_bot_token_configured && (
                <span className="pill tiny ok">Saved</span>
              )}
            </label>
            <div className="input-with-action">
              <input
                id="tg-token"
                type={showToken ? 'text' : 'password'}
                placeholder={appSettings?.telegram_bot_token_configured ? 'Leave blank to keep saved token' : '123456:ABC-DEF...'}
                value={tgBotToken}
                onChange={(e) => setTgBotToken(e.target.value)}
                autoComplete="off"
              />
              <button
                className="icon-btn"
                type="button"
                aria-label={showToken ? 'Hide token' : 'Show token'}
                onClick={() => setShowToken((v) => !v)}
              >
                {showToken ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
            <span className="field-hint">Create a bot via <code>@BotFather</code> in Telegram.</span>
          </div>

          <div className="form-row-2">
            <div className="field">
              <label htmlFor="tg-chat">Chat ID</label>
              <input
                id="tg-chat"
                type="text"
                placeholder="987654321"
                value={tgChatId}
                onChange={(e) => setTgChatId(e.target.value)}
              />
              <span className="field-hint">Find yours via <code>@userinfobot</code>.</span>
            </div>

            <div className="field">
              <label htmlFor="offline-min">Offline threshold (min)</label>
              <input
                id="offline-min"
                type="number"
                min={1}
                max={1440}
                value={offlineMin}
                onChange={(e) => setOfflineMin(Number(e.target.value))}
                required
              />
              <span className="field-hint">Alert after silence exceeds this limit.</span>
            </div>
          </div>

          <div className="btn-row">
            <button className="btn primary" type="submit" disabled={busy}>Save settings</button>
            <button className="btn" type="button" disabled={busy} onClick={() => void onTestTelegram()}>
              Send test alert
            </button>
            {appSettings?.telegram_bot_token_configured && (
              <button className="btn ghost danger-text" type="button" disabled={busy} onClick={() => void onClearBotToken()}>
                Clear token
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="card settings-card">
        <div className="card-heading">
          <div className="icon-badge green"><LeafIcon size={18} /></div>
          <div>
            <h2>Greenhouses (Raspberry Pi edges)</h2>
            <p className="muted small">Register a Pi or rotate its API token. Tokens are hashed in D1.</p>
          </div>
        </div>

        <form className="form-grid" onSubmit={(e) => void onProvisionEdge(e)}>
          <div className="form-row-2">
            <div className="field">
              <label htmlFor="edge-id">Edge ID</label>
              <input
                id="edge-id"
                type="text"
                pattern="[a-z0-9][a-z0-9_-]{0,63}"
                value={newEdgeId}
                onChange={(e) => setNewEdgeId(e.target.value)}
                required
              />
              <span className="field-hint">Lowercase letters, digits, <code>-</code> or <code>_</code>.</span>
            </div>
            <div className="field">
              <label htmlFor="edge-name">Display name</label>
              <input
                id="edge-name"
                type="text"
                value={newEdgeName}
                onChange={(e) => setNewEdgeName(e.target.value)}
                required
              />
            </div>
          </div>
          <div className="btn-row">
            <button className="btn primary" type="submit" disabled={busy}>Add / rotate edge token</button>
          </div>
        </form>

        {provisioned && (
          <div className="env-snippet">
            <div className="env-snippet-head">
              <span>Copy into <code>/etc/greenhouse/edge.env</code> on the Pi (shown once)</span>
              <button className="btn small-btn" type="button" onClick={() => void onCopyEnvSnippet()}>
                {copied ? <><CheckIcon size={14} /> Copied</> : <><CopyIcon size={14} /> Copy</>}
              </button>
            </div>
            <pre>{envSnippet}</pre>
          </div>
        )}

        {edges.length > 0 && (
          <div className="table-wrap edge-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Edge ID</th>
                  <th>Name</th>
                  <th>Status</th>
                  <th>Last seen</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {edges.map((edge) => (
                  <tr key={edge.id}>
                    <td><code>{edge.id}</code></td>
                    <td>{edge.name}</td>
                    <td>
                      <span className={`pill small ${edge.online ? 'ok' : 'bad'}`}>
                        <span className={`dot ${edge.online ? 'ok' : 'bad'}`} />
                        {edge.online ? 'Online' : 'Offline'}
                      </span>
                    </td>
                    <td className="tabular muted">{formatRelative(edge.last_seen_at)}</td>
                    <td style={{ textAlign: 'right' }}>
                      {confirmDeleteId === edge.id ? (
                        <div className="inline-confirm">
                          <button className="btn small-btn danger" type="button" disabled={busy} onClick={() => void onDeleteEdge(edge.id)}>
                            Confirm delete
                          </button>
                          <button className="btn small-btn" type="button" onClick={() => setConfirmDeleteId(null)}>
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          className="btn small-btn ghost danger-text"
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(edge.id)}
                        >
                          <TrashIcon size={14} /> Delete
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card settings-card">
        <div className="card-heading">
          <div className="icon-badge amber"><EyeIcon size={18} /></div>
          <div>
            <h2>Dashboard password</h2>
            <p className="muted small">Change the password used to sign into this cloud dashboard.</p>
          </div>
        </div>

        <form className="form-grid" onSubmit={(e) => void onChangePassword(e)}>
          <div className="field">
            <label htmlFor="pw-current">Current password</label>
            <div className="input-with-action">
              <input
                id="pw-current"
                type={showPw ? 'text' : 'password'}
                value={currentPw}
                onChange={(e) => setCurrentPw(e.target.value)}
                required
              />
              <button
                className="icon-btn"
                type="button"
                aria-label={showPw ? 'Hide passwords' : 'Show passwords'}
                onClick={() => setShowPw((v) => !v)}
              >
                {showPw ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>
          <div className="form-row-2">
            <div className="field">
              <label htmlFor="pw-next">New password</label>
              <input
                id="pw-next"
                type={showPw ? 'text' : 'password'}
                value={nextPw}
                onChange={(e) => setNextPw(e.target.value)}
                required
                minLength={8}
              />
            </div>
            <div className="field">
              <label htmlFor="pw-confirm">Confirm new password</label>
              <input
                id="pw-confirm"
                type={showPw ? 'text' : 'password'}
                value={nextPwConfirm}
                onChange={(e) => setNextPwConfirm(e.target.value)}
                required
                minLength={8}
              />
            </div>
          </div>
          <div className="btn-row">
            <button className="btn primary" type="submit" disabled={busy}>Update password</button>
          </div>
        </form>
      </section>

      {currentUser.role === 'admin' && (
        <section className="card settings-card">
          <div className="card-heading">
            <div className="icon-badge blue"><UsersIcon size={18} /></div>
            <div>
              <h2>Accounts (Admin)</h2>
              <p className="muted small">Create user accounts. Each user owns and sees only their own greenhouses and Telegram alerts.</p>
            </div>
          </div>

          <form className="form-grid" onSubmit={(e) => void onCreateUser(e)}>
            <div className="form-row-2">
              <div className="field">
                <label htmlFor="new-username">Username</label>
                <input
                  id="new-username"
                  type="text"
                  pattern="[a-z0-9][a-z0-9._-]{1,31}"
                  placeholder="alice"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  required
                />
                <span className="field-hint">Lowercase letters, digits, <code>.</code>, <code>-</code>, or <code>_</code>.</span>
              </div>
              <div className="field">
                <label htmlFor="new-user-pw">Temporary password</label>
                <input
                  id="new-user-pw"
                  type="password"
                  placeholder="Min 8 characters"
                  value={newUserPw}
                  onChange={(e) => setNewUserPw(e.target.value)}
                  required
                  minLength={8}
                />
              </div>
            </div>
            <div className="btn-row">
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value === 'admin' ? 'admin' : 'user')}
                aria-label="Account role"
              >
                <option value="user">User</option>
                <option value="admin">Admin</option>
              </select>
              <button className="btn primary" type="submit" disabled={busy}>Create account</button>
            </div>
          </form>

          {users.length > 0 && (
            <div className="table-wrap edge-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Username</th>
                    <th>Role</th>
                    <th>Greenhouses</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    return (
                      <tr key={u.id}>
                        <td>
                          <code>{u.username}</code>
                          {isSelf && <span className="pill tiny neutral" style={{ marginLeft: 6 }}>You</span>}
                        </td>
                        <td>
                          <span className={`pill tiny ${u.role === 'admin' ? 'info' : 'neutral'}`}>
                            {u.role}
                          </span>
                        </td>
                        <td className="tabular">{u.edges_count}</td>
                        <td>
                          <span className={`pill small ${u.disabled ? 'bad' : 'ok'}`}>
                            {u.disabled ? 'Disabled' : 'Active'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {isSelf ? (
                            <span className="muted small">—</span>
                          ) : confirmDeleteUserId === u.id ? (
                            <div className="inline-confirm">
                              <button className="btn small-btn danger" type="button" disabled={busy} onClick={() => void onDeleteUser(u.id, u.username)}>
                                Confirm delete
                              </button>
                              <button className="btn small-btn" type="button" onClick={() => setConfirmDeleteUserId(null)}>
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-confirm">
                              <button className="btn small-btn" type="button" disabled={busy} onClick={() => void onToggleUserDisabled(u)}>
                                {u.disabled ? 'Enable' : 'Disable'}
                              </button>
                              <button className="btn small-btn ghost danger-text" type="button" disabled={busy} onClick={() => setConfirmDeleteUserId(u.id)}>
                                <TrashIcon size={14} /> Delete
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
