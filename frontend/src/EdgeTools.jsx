import { useEffect, useState } from "react";
import { CloudRain, Copy, Droplets, Radio, Sparkles, Sprout, UserRound } from "lucide-react";
import { api, time } from "./edge";

const ROLES = ["viewer", "operator", "admin"];
const MAX_CAPTURE_AGE_S = 60;
const REFUSAL_TEXT = {
  stale_reading: "The latest reading is too old. Wait for a fresh sample.",
  dry_equals_wet: "Dry and wet values would be identical. Recalibrate with a clear difference.",
};
const KIND_LABEL = {
  ula: "Thread / OMR",
  global: "global",
  "link-local": "link-local (not routable)",
  ipv4: "LAN",
};
const PLANT_FIELDS = [
  ["low_threshold", "Start threshold (%)"],
  ["high_threshold", "Stop threshold (%)"],
  ["max_run_s", "Maximum run (s)"],
  ["daily_max_s", "Daily limit (s)"],
  ["min_interval_s", "Minimum interval (s)"],
];
const EMPTY_PROFILE = { name: "", growth_stage: "", soil_type: "", notes: "" };

function fmtAge(ageS) {
  if (ageS == null) return "No reading yet";
  if (ageS < 60) return Math.round(ageS) + " s ago";
  if (ageS < 3600) return Math.floor(ageS / 60) + " min ago";
  return Math.floor(ageS / 3600) + " h ago";
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

export function IrrigationAdvice() {
  const [advice, setAdvice] = useState(null);
  const [state, setState] = useState("loading");

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await api("/irrigation/advice");
        if (!active) return;
        setAdvice(next);
        setState("online");
      } catch (err) {
        if (!active) return;
        setState(err.status === 404 ? "unsupported" : "offline");
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const recommendation = advice?.recommendation === "defer" ? "Defer irrigation" : "Use threshold rules";
  return (
    <section className="panel" aria-label="Irrigation advice">
      <div className="section-title">
        <h2>
          <CloudRain size={18} /> Irrigation advice
        </h2>
        {advice?.mode && <span className="edge-badge">{advice.mode}</span>}
      </div>
      {advice ? (
        <>
          <p>
            <strong>{recommendation}</strong> · {advice.reason}
          </p>
          {advice.recommendation === "defer" && advice.defer_until && (
            <p>Defer until {time(advice.defer_until)}</p>
          )}
          <small>
            {advice.mode === "enabled"
              ? "Applied to automatic irrigation"
              : advice.mode === "observe"
                ? "Automatic irrigation uses threshold rules"
                : "Weather advice disabled"}
            {" · Forecast: "}
            {advice.forecast_status}
            {advice.forecast_fetched_at ? " · fetched " + time(advice.forecast_fetched_at) : ""}
            {advice.evaluated_at ? " · evaluated " + time(advice.evaluated_at) : ""}
          </small>
        </>
      ) : (
        <p>
          {state === "unsupported"
            ? "This backend does not provide irrigation advice."
            : state === "loading"
              ? "Loading irrigation advice…"
              : "Irrigation advice unavailable on this device."}
        </p>
      )}
    </section>
  );
}

export function PlantProfilePanel({ canWrite, onSaved }) {
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [saved, setSaved] = useState(null);
  const [options, setOptions] = useState(null);
  const [custom, setCustom] = useState(null);
  const [choice, setChoice] = useState("current");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [suggestion, setSuggestion] = useState("");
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
      setSuggestion("");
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
      setSuggestion([result.reason, ...(result.missing_information ?? [])].filter(Boolean).join(" · "));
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
      <div className="section-title">
        <h2>
          <Sprout size={18} /> Current plant
        </h2>
      </div>
      <p className="edge-note">One plant profile and one watering configuration are active at a time. Change the profile below and choose how to configure watering.</p>
      {saved ? (
        <dl>
          <dt>Plant name</dt><dd>{saved.name}</dd>
          <dt>Growth stage</dt><dd>{saved.growth_stage || "Not provided"}</dd>
          <dt>Soil type</dt><dd>{saved.soil_type || "Not provided"}</dd>
          <dt>Notes</dt><dd>{saved.notes || "Not provided"}</dd>
        </dl>
      ) : (
        <p>No plant profile yet. Current settings remain active.</p>
      )}
      {error && <p className="edge-error" role="alert">{error}</p>}
      {canWrite && (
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
          </div>
        </form>
      )}
      {open && options && selected && (
        <div className="modal-backdrop"><div className="modal edge-form" role="dialog" aria-modal="true" aria-label="Select plant configuration">
          <h3 className="edge-subtitle">Select shared watering configuration</h3>
          <p className="edge-note">Confirming applies the selected settings to the shared pump. AI suggestions are editable and must be confirmed.</p>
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
                <button className="secondary-button" type="button" disabled={busy} onClick={() => void suggest()}>
                  <Sparkles size={15} /> {busy ? "Thinking…" : "Suggest with AI"}
                </button>
              </div>
              {telemetry && (
                <div className="telemetry-chips" aria-label="Telemetry used for suggestion">
                  <span className="edge-badge">
                    {telemetry.sample_count} readings ({telemetry.span_hours}h)
                  </span>
                  {telemetry.soil_dynamics?.dry_down_pct_per_hour != null && (
                    <span className="edge-badge">Dry-down {telemetry.soil_dynamics.dry_down_pct_per_hour}%/h</span>
                  )}
                  {telemetry.soil_dynamics?.rebound_per_10s_avg != null && (
                    <span className="edge-badge">Rebound +{telemetry.soil_dynamics.rebound_per_10s_avg}% / 10s</span>
                  )}
                  <span className="edge-badge">{telemetry.watering?.total_runs ?? 0} runs</span>
                  {telemetry.soil_dynamics?.runs_without_response > 0 && (
                    <span className="edge-badge warn">
                      {telemetry.soil_dynamics.runs_without_response} runs with no soil response
                    </span>
                  )}
                </div>
              )}
              {suggestion && <p className="edge-status">{suggestion}</p>}
            </>
          )}
          <div className="edge-actions">
            <button className="primary-button" type="button" disabled={busy} onClick={() => void save()}>
              Confirm
            </button>
            <button className="secondary-button" type="button" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
          {error && <p className="edge-error" role="alert">{error}</p>}
        </div></div>
      )}
    </section>
  );
}

export function SoilCalibration({ latest, settings, status, canWrite, onCalibrated }) {
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);

  const serverMs = status?.now ? Date.parse(status.now) : Date.now();
  const ageS = latest?.ts ? Math.max(0, (serverMs - Date.parse(latest.ts)) / 1000) : null;
  const fresh = latest?.soil_raw != null && ageS !== null && ageS < MAX_CAPTURE_AGE_S;

  async function capture(which) {
    setBusy(which);
    setResult(null);
    try {
      const r = await api("/calibrate/" + which, { method: "POST", body: {} });
      await onCalibrated?.();
      setResult({
        kind: "ok",
        text: `Captured raw ${r.captured_raw} as ${which.toUpperCase()}. Dry ${r.soil_dry_raw}, wet ${r.soil_wet_raw}.`,
      });
    } catch (err) {
      let text = err.message || "Capture failed";
      if (err.status === 409) text = `Refused (${err.code}): ${REFUSAL_TEXT[err.code] ?? err.message}`;
      setResult({ kind: "error", text });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel" aria-label="Soil calibration">
      <div className="section-title">
        <h2>
          <Droplets size={18} /> Soil calibration
        </h2>
      </div>
      <p>
        Hold the probe in dry air and capture DRY, then submerge the probe in water (not the electronics) and capture
        WET. Samples must be less than {MAX_CAPTURE_AGE_S} s old.
      </p>
      <div className="reading-row">
        <div>
          <strong>Current raw soil: {latest?.soil_raw ?? "—"}</strong>
          <small>
            {fmtAge(ageS)}
            {ageS !== null && !fresh ? (latest?.soil_raw == null ? " · soil unavailable" : " · too old to capture") : ""}
            {latest?.soil_pct != null ? ` · ${Math.round(latest.soil_pct)}%` : ""}
          </small>
        </div>
        <div>
          <strong>
            DRY {settings?.soil_dry_raw ?? "—"} · WET {settings?.soil_wet_raw ?? "—"}
          </strong>
        </div>
      </div>
      <div className="edge-actions spaced">
        <button
          type="button"
          className="primary-button"
          disabled={!canWrite || !fresh || busy !== null}
          onClick={() => void capture("dry")}
        >
          {busy === "dry" ? "Capturing…" : "Capture DRY"}
        </button>
        <button
          type="button"
          className="primary-button"
          disabled={!canWrite || !fresh || busy !== null}
          onClick={() => void capture("wet")}
        >
          {busy === "wet" ? "Capturing…" : "Capture WET"}
        </button>
      </div>
      {!canWrite && <small className="edge-note">Only admins can capture calibration values while Edge is online.</small>}
      {result && (
        <p className={result.kind === "ok" ? "edge-status" : "edge-error"} role={result.kind === "ok" ? "status" : "alert"}>
          {result.text}
        </p>
      )}
    </section>
  );
}

function NetworkRow({ addr }) {
  const [copied, setCopied] = useState("idle");
  async function onCopy() {
    setCopied((await copyText(addr.address)) ? "ok" : "fail");
    setTimeout(() => setCopied("idle"), 1500);
  }
  return (
    <div className="reading-row">
      <Radio size={16} />
      <div>
        <strong>{KIND_LABEL[addr.kind] ?? addr.kind}</strong>
        <small title={addr.coap_url}>{addr.address}</small>
      </div>
      <button type="button" className="secondary-button compact" onClick={onCopy} aria-label={`Copy ${addr.address}`}>
        <Copy size={14} /> {copied === "ok" ? "Copied" : copied === "fail" ? "Select & copy" : "Copy"}
      </button>
    </div>
  );
}

export function NetworkCard({ network }) {
  if (!network) return null;
  return (
    <section className="panel" aria-label="Network addresses">
      <div className="section-title">
        <h2>Sensor target</h2>
      </div>
      <p>
        Use the Pi mesh-local EID from <code>sudo ot-ctl ipaddr mleid</code> and UDP port{" "}
        <strong>{network.coap_port}</strong> (<code>POST /sensor</code>).
      </p>
      {network.error ? (
        <p>Could not read network interfaces: {network.error}</p>
      ) : network.thread_iface_present ? (
        (network.thread ?? []).map((a) => <NetworkRow key={a.address} addr={a} />)
      ) : (
        <p>
          Thread interface <code>{network.thread_iface}</code> not found. Is the OpenThread border router running?
        </p>
      )}
      {network.lan?.length > 0 && (
        <>
          <h3 className="edge-subtitle">LAN</h3>
          {network.lan.map((a) => (
            <NetworkRow key={a.address} addr={a} />
          ))}
        </>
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
        {error && <p className="edge-error" role="alert">{error}</p>}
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
    if (await update(() => api("/users/" + encodeURIComponent(resetId) + "/password", { method: "POST", body: { password: pw } }))) {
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
      {error && <p className="edge-error" role="alert">{error}</p>}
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
                void update(() => api("/users/" + encodeURIComponent(u.id), { method: "PATCH", body: { role: selected } }));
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
              onClick={() => void update(() => api("/users/" + encodeURIComponent(u.id), { method: "PATCH", body: { disabled: !u.disabled } }))}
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
