import { SymbolIcon } from "./Symbol";
import { useEffect, useState } from "react";
import { CloudRain, Sparkles, UserRound } from "lucide-react";
import { api, time } from "./edge";

const ROLES = ["viewer", "operator", "admin"];
const PLANT_FIELDS = [
  ["low_threshold", "Start threshold (%)"],
  ["high_threshold", "Stop threshold (%)"],
  ["max_run_s", "Maximum run (s)"],
  ["daily_max_s", "Daily limit (s)"],
  ["min_interval_s", "Minimum interval (s)"],
];
const EMPTY_PROFILE = { name: "", growth_stage: "", soil_type: "", notes: "" };

export function IrrigationAdvice() {
  const [advice, setAdvice] = useState(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await api("/irrigation/advice");
        if (!active) return;
        setAdvice(next);
      } catch {
        if (active) setAdvice(null);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  if (!advice || advice.mode === "disabled") return null;
  const recommendation = advice.recommendation === "defer" ? "Defer irrigation" : "Use threshold rules";
  return (
    <section className="panel" aria-label="Irrigation advice">
      <div className="section-title">
        <h2>
          <CloudRain size={18} /> Irrigation advice
        </h2>
        {advice?.mode && <span className="edge-badge">{advice.mode}</span>}
      </div>

      <p>
        <strong>{recommendation}</strong> · {advice.reason}
      </p>
      {advice.recommendation === "defer" && advice.defer_until && (
        <p>Defer until {time(advice.defer_until)}</p>
      )}
      {advice.mode === "observe" && <small>Advisory only · watering follows thresholds.</small>}
    </section>
  );
}

export function PlantProfilePanel({ canWrite, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [saved, setSaved] = useState();
  const [options, setOptions] = useState(null);
  const [custom, setCustom] = useState(null);
  const [choice, setChoice] = useState("current");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [suggestion, setSuggestion] = useState(null);
  const [telemetry, setTelemetry] = useState(null);

  useEffect(() => {
    void api("/plant-profile")
      .then(({ profile: value }) => {
        setSaved(value);
        if (value) setProfile(value);
      })
      .catch((err) => setError(err.message || "Could not load plant profile"));
  }, []);

  async function showOptions(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await api("/plant-profile/config-options");
      setOptions(data);
      setCustom({ ...data.current });
      setChoice("current");
      setSuggestion(null);
      setTelemetry(null);
      setOpen(true);
    } catch (err) {
      setError(err.message || "Could not load configuration");
    } finally {
      setBusy(false);
    }
  }

  async function suggest() {
    if (!options) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("/plant-profile/config-suggestion", {
        method: "POST",
        body: { profile, settings_version: options.settings_version },
        signal: AbortSignal.timeout(50_000),
      });
      setCustom((prev) => (prev ? { ...prev, ...result.suggested_patch } : prev));
      setTelemetry(result.telemetry_summary ?? null);
      setSuggestion({ reason: result.reason, missing: result.missing_information ?? [], patch: result.suggested_patch });
    } catch (err) {
      setError(err.message || "Suggestion failed");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!options || !custom) return;
    setBusy(true);
    setError("");
    try {
      const base = { profile, settings_version: options.settings_version };
      const body =
        choice === "custom"
          ? { ...base, config_choice: "custom", custom_config: custom }
          : { ...base, config_choice: choice };
      const result = await api("/plant-profile", { method: "PUT", body });
      setSaved(result.profile);
      setEditing(false);
      setOpen(false);
      await onSaved?.();
    } catch (err) {
      setError(err.message || "Could not save plant profile");
    } finally {
      setBusy(false);
    }
  }

  const selected = choice === "current" ? options?.current : choice === "default" ? options?.default : custom;

  return (
    <section className="panel" aria-label="Plant profile">
      <div className="profile-banner">
        <span className="icon-box">
          <SymbolIcon name="eco" size={26} />
        </span>
        <div>
          <div className="profile-heading">
            <h2>Current plant</h2>
            {saved !== undefined && <span className="badge">{saved?.name || "No profile assigned"}</span>}
          </div>
          <p>
            {[saved?.growth_stage, saved?.soil_type, saved?.notes].filter(Boolean).join(" · ") ||
              "One profile controls the shared pump. Set the plant profile to configure watering thresholds."}
          </p>
        </div>
        {canWrite && !editing && (
          <button className="primary-button" onClick={() => setEditing(true)}>
            {!saved && <SymbolIcon name="add" />}
            {saved ? "Edit profile" : "Add profile"}
          </button>
        )}
      </div>
      {error && !open && (
        <p className="edge-error" role="alert">
          {error}
        </p>
      )}
      {canWrite && editing && (
        <form className="edge-form" onSubmit={showOptions}>
          <div className="edge-form-grid">
            {[
              ["name", "Plant name", 100],
              ["growth_stage", "Growth stage", 100],
              ["soil_type", "Soil type", 150],
              ["notes", "Notes", 500],
            ].map(([key, label, maxLen]) => (
              <label className="edge-field" key={key}>
                {label}
                <input
                  required={key === "name"}
                  maxLength={maxLen}
                  value={profile[key]}
                  onChange={(e) => setProfile({ ...profile, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <div className="edge-actions">
            <button className="primary-button" type="submit" disabled={busy}>
              Confirm plant change
            </button>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                setProfile(saved ?? EMPTY_PROFILE);
                setEditing(false);
                setOpen(false);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {canWrite && open && options && selected && (
        <div className="modal-backdrop">
          <div
            className="modal edge-form"
            role="dialog"
            aria-modal="true"
            aria-label="Select plant configuration"
          >
            <h3 className="edge-subtitle">Select shared watering configuration</h3>
            <p className="edge-note">
              Confirm to apply these settings to the shared pump. You can edit AI suggestions first.
            </p>
            <div className="pill-tabs" role="group" aria-label="Configuration source">
              {["current", "default", "custom"].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={choice === value}
                  disabled={busy}
                  onClick={() => setChoice(value)}
                >
                  {value}
                </button>
              ))}
            </div>
            <div className="edge-form-grid">
              {PLANT_FIELDS.map(([key, label]) => (
                <label className="edge-field" key={key}>
                  {label}
                  <input
                    type="number"
                    step={key.includes("threshold") ? "any" : 1}
                    value={selected[key]}
                    readOnly={choice !== "custom"}
                    onChange={(e) => {
                      const value = e.target.valueAsNumber;
                      setCustom((prev) => (prev ? { ...prev, [key]: value } : prev));
                    }}
                  />
                </label>
              ))}
            </div>
            {choice === "custom" && (
              <>
                <div className="edge-actions">
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void suggest()}
                  >
                    <Sparkles size={15} /> {busy ? "Thinking…" : "Suggest with AI"}
                  </button>
                </div>
                {telemetry && (
                  <div className="telemetry-chips" aria-label="Telemetry used for suggestion">
                    <span className="edge-badge">
                      {telemetry.sample_count} readings ({telemetry.span_hours}h)
                    </span>
                    {telemetry.soil_dynamics?.dry_down_pct_per_hour != null && (
                      <span className="edge-badge">
                        Dry-down {telemetry.soil_dynamics.dry_down_pct_per_hour}%/h
                      </span>
                    )}
                    {telemetry.soil_dynamics?.rebound_per_10s_avg != null && (
                      <span className="edge-badge">
                        Rebound +{telemetry.soil_dynamics.rebound_per_10s_avg}% / 10s
                      </span>
                    )}
                    <span className="edge-badge">{telemetry.watering?.total_runs ?? 0} runs</span>
                    {telemetry.soil_dynamics?.runs_without_response > 0 && (
                      <span className="edge-badge warn">
                        {telemetry.soil_dynamics.runs_without_response} runs with no soil response
                      </span>
                    )}
                  </div>
                )}
                {suggestion && (
                  <div className="ai-result" aria-live="polite">
                    <section aria-label="Explanation">
                      <h4>Explanation</h4>
                      {suggestion.reason.split(/\n+|(?<=[.!?])\s+(?=[A-ZÀ-Ỹ])/u).filter(Boolean).map((sentence, index) => (
                        <p key={index}>{sentence}</p>
                      ))}
                    </section>
                    <section aria-label="Conclusion">
                      <h4>Conclusion</h4>
                      {Object.keys(suggestion.patch).length ? (
                        <>
                          <p>The AI suggested the following values. Review and edit them before confirming:</p>
                          <ul>
                            {PLANT_FIELDS.filter(([key]) => Object.hasOwn(suggestion.patch, key)).map(([key, label]) => (
                              <li key={key}>{label}: {suggestion.patch[key]}</li>
                            ))}
                          </ul>
                        </>
                      ) : <p>The AI did not suggest changes to the current settings.</p>}
                    </section>
                    {suggestion.missing.length > 0 && (
                      <section aria-label="Information needed">
                        <h4>Information needed</h4>
                        <ul>{suggestion.missing.map((item, index) => <li key={index}>{item}</li>)}</ul>
                      </section>
                    )}
                  </div>
                )}
              </>
            )}
            <div className="edge-actions">
              <button className="primary-button" type="button" disabled={busy} onClick={() => void save()}>
                Confirm
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
            </div>
            {error && (
              <p className="edge-error" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function ChangePasswordPanel({ onChanged }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/auth/password", {
        method: "POST",
        body: { current_password: current, new_password: next },
      });
      onChanged?.();
    } catch (err) {
      setError(err.message || "Could not change password");
    } finally {
      setCurrent("");
      setNext("");
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-label="Change password">
      <div className="section-title">
        <h2>Change password</h2>
      </div>
      <form className="edge-form" onSubmit={submit}>
        <label className="edge-field">
          Current password
          <input
            required
            minLength={5}
            maxLength={128}
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </label>
        <label className="edge-field">
          New password
          <input
            required
            minLength={5}
            maxLength={128}
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
        <div className="edge-actions">
          <button className="primary-button" disabled={busy}>
            {busy ? "Saving…" : "Change password"}
          </button>
        </div>
        {error && (
          <p className="edge-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

export function AccountsPanel({ currentUser, onCurrentUser }) {
  const [users, setUsers] = useState([]);
  const [username, setUsername] = useState("");
  const [role, setRole] = useState("viewer");
  const [password, setPassword] = useState("");
  const [resetId, setResetId] = useState(null);
  const [reset, setReset] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let active = true;
    void api("/users")
      .then(({ users: accounts }) => {
        if (active) setUsers(accounts);
      })
      .catch((err) => {
        if (active) setError(err.message || "Could not load users");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function update(action) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const { user } = await action();
      setUsers((accounts) =>
        accounts.some((account) => account.id === user.id)
          ? accounts.map((account) => (account.id === user.id ? user : account))
          : [...accounts, user],
      );
      if (user.id === currentUser.id) onCurrentUser?.(user);
      return true;
    } catch (err) {
      setError(err.message || "Request failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(event) {
    event.preventDefault();
    if (busy) return;
    const pw = password;
    setPassword("");
    if (await update(() => api("/users", { method: "POST", body: { username, role, password: pw } }))) {
      setUsername("");
    }
  }

  async function resetPassword(event) {
    event.preventDefault();
    if (!resetId || busy) return;
    const pw = reset;
    setReset("");
    if (
      await update(() =>
        api("/users/" + encodeURIComponent(resetId) + "/password", {
          method: "POST",
          body: { password: pw },
        }),
      )
    ) {
      setResetId(null);
    }
  }

  return (
    <section className="panel" aria-label="User accounts">
      <div className="section-title">
        <h2>
          <UserRound size={18} /> Accounts
        </h2>
      </div>
      {error && (
        <p className="edge-error" role="alert">
          {error}
        </p>
      )}
      <form className="edge-form" onSubmit={create}>
        <h3 className="edge-subtitle">Create user</h3>
        <div className="edge-form-grid">
          <label className="edge-field">
            Username
            <input
              type="text"
              required
              minLength={3}
              maxLength={32}
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label className="edge-field">
            Role
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="edge-field">
          Temporary password
          <input
            required
            minLength={5}
            maxLength={128}
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <div className="edge-actions">
          <button className="primary-button" disabled={busy}>
            Create user
          </button>
        </div>
      </form>
      {users.map((u) => (
        <div className="reading-row account-row" key={u.id}>
          <div>
            <strong>{u.username}</strong>
            {u.disabled && <small> (disabled)</small>}
          </div>
          <div className="account-controls">
            <select
              aria-label={`Role for ${u.username}`}
              value={u.role}
              disabled={busy}
              onChange={(e) => {
                const selected = e.target.value;
                void update(() =>
                  api("/users/" + encodeURIComponent(u.id), { method: "PATCH", body: { role: selected } }),
                );
              }}
            >
              {ROLES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`secondary-button compact${u.disabled ? "" : " danger-text"}`}
              disabled={busy}
              onClick={() =>
                void update(() =>
                  api("/users/" + encodeURIComponent(u.id), {
                    method: "PATCH",
                    body: { disabled: !u.disabled },
                  }),
                )
              }
            >
              {u.disabled ? "Re-enable" : "Disable"}
            </button>
            <button
              type="button"
              className="secondary-button compact"
              disabled={busy}
              onClick={() => {
                setReset("");
                setResetId(u.id);
              }}
            >
              Reset password
            </button>
          </div>
          {resetId === u.id && (
            <form className="edge-form nested" onSubmit={resetPassword}>
              <label className="edge-field">
                Temporary password
                <input
                  required
                  minLength={5}
                  maxLength={128}
                  type="password"
                  autoComplete="new-password"
                  value={reset}
                  onChange={(e) => setReset(e.target.value)}
                />
              </label>
              <div className="edge-actions">
                <button className="primary-button" disabled={busy}>
                  Set password
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setReset("");
                    setResetId(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      ))}
    </section>
  );
}
