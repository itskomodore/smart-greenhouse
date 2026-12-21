import { SymbolIcon } from "./Symbol";
import { useEffect, useRef, useState } from "react";
import { Droplets } from "lucide-react";
import { api, time } from "./edge";
import { IrrigationAdvice } from "./EdgeTools";

const pending = (cmd) => ["pending", "sent"].includes(cmd?.state);

function RuleEditor({ settings, close, refresh }) {
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  async function save(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const patch = { auto_enabled: form.has("auto_enabled") };
    for (const [key, value] of form) if (key !== "auto_enabled") patch[key] = Number(value);
    if (patch.low_threshold >= patch.high_threshold)
      return setMessage("Start moisture must be lower than stop moisture.");
    if (patch.daily_max_s < patch.max_run_s) return setMessage("Daily budget must cover a full run.");
    setSaving(true);
    try {
      await api("/settings", { method: "PUT", body: patch });
      await refresh();
      close();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="rule-editor" onSubmit={save}>
      <p>These limits apply to the shared pump across all sensor nodes.</p>
      <label>
        <input name="auto_enabled" type="checkbox" defaultChecked={settings.auto_enabled} /> Enable automatic
        watering
      </label>
      {[
        ["low_threshold", "Start below (%)", 0, 100],
        ["high_threshold", "Stop at (%)", 0, 100],
        ["max_run_s", "Maximum run (s)", 1, 600],
        ["daily_max_s", "Daily budget (s)", 1],
        ["min_interval_s", "Rest between runs (s)", 0],
      ].map(([key, label, min, max]) => (
        <label key={key}>
          {label}
          <input
            type="number"
            name={key}
            min={min}
            max={max}
            step={key.endsWith("_threshold") ? "any" : 1}
            required
            defaultValue={settings[key]}
          />
        </label>
      ))}
      {message && <p role="alert">{message}</p>}
      <div>
        <button className="primary-button" disabled={saving}>
          Save rules
        </button>
        <button type="button" className="text-button" disabled={saving} onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function History({ events }) {
  return (
    <section className="panel">
      <div className="section-title">
        <h2>Watering history</h2>
      </div>
      {!events?.length && <p>{events ? "No watering sessions yet." : "History unavailable."}</p>}
      {events?.map((e) => (
        <article key={e.id} className="reading-row">
          <Droplets size={17} />
          <div>
            <strong>
              {time(e.ts_start)} · {e.trigger}
            </strong>
            <small>{e.reason}</small>
          </div>
          <span>
            {e.result}
            {e.ts_end && " · " + Math.round((Date.parse(e.ts_end) - Date.parse(e.ts_start)) / 1000) + " s"}
          </span>
        </article>
      ))}
    </section>
  );
}

export function Watering({ data, user, refresh, offline }) {
  const { status, settings, events } = data;
  const [duration, setDuration] = useState(30);
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const ticket = useRef(0);
  const max = settings?.max_run_s;
  const state = offline ? "unknown" : (status?.pump.state ?? "unknown");
  const canWrite = user.role !== "viewer";
  const valid = Number.isInteger(duration) && duration > 0 && duration <= max;
  const inProgress = pending(status?.pump.command) || pending(result);
  const blocked = state !== "off" || !status?.db || !valid || inProgress || !!busy;

  useEffect(() => {
    if (!pending(result)) return;
    let disposed = false;
    let timer;
    const deadline = Date.now() + 315000;
    async function poll() {
      if (Date.now() > deadline) {
        setError("Could not verify the final command state. Check the live controller before retrying.");
        setResult(null);
        return;
      }
      try {
        const cmd = await api("/commands/" + result.id);
        if (disposed) return;
        if (!pending(cmd)) {
          setResult(cmd);
          setError("");
          refresh();
          return;
        }
      } catch {
        if (!disposed) setError("Command status unavailable. Check the pump before retrying.");
      }
      if (!disposed) timer = setTimeout(poll, 2500);
    }
    timer = setTimeout(poll, 1500);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [result, refresh]);

  async function send(cmd) {
    const current = ++ticket.current;
    setBusy(cmd);
    setError("");
    setResult(null);
    const id = globalThis.crypto?.randomUUID?.();
    try {
      const body = cmd === "on" ? { cmd, id, duration_s: duration } : { cmd, id };
      const response = await api("/pump?wait_ms=4000", { method: "POST", body });
      if (ticket.current === current) setResult(response.command);
    } catch (e) {
      if (ticket.current === current) {
        setError(e.status ? e.message : "No confirmation. Check the pump state.");
        if (id && (!e.status || e.code === "controller_busy")) setResult({ id, state: "pending" });
      }
    } finally {
      if (ticket.current === current) {
        setBusy("");
        refresh();
      }
    }
  }
  const command = result ?? status?.pump.command;
  return (
    <>
      <section className="watering-hero">
        <div className="pump-heading">
          <div>
            <div className="watering-top">
              <span className="watering-pill">Main pump</span>
              {status && !offline && (
                <span className="eyebrow">AUTO · {status.auto_enabled ? "ON" : "OFF"}</span>
              )}
            </div>
            <div className="watering-focus">
              <div>
                <h2>{state === "unknown" ? "Unknown" : state === "on" ? "On" : "Off"}</h2>
                <p>
                  {state === "unknown"
                    ? "Pump state is unconfirmed. Verify actuator connectivity before starting a cycle."
                    : status?.pump.since && "State since " + time(status.pump.since)}
                </p>
              </div>
            </div>
          </div>
          <span className="icon-box">
            <SymbolIcon name="water_pump" size={34} />
          </span>
        </div>
        {canWrite ? (
          <div className="pump-actions">
            <label>
              Duration (s)
              <input
                type="number"
                min="1"
                max={max}
                value={duration}
                onChange={(e) => setDuration(e.target.value === "" ? "" : Number(e.target.value))}
              />
            </label>
            <button disabled={blocked} onClick={() => send("on")}>
              <SymbolIcon name="play_arrow" />
              {busy === "on" ? "Starting…" : "Start watering"}
            </button>
            <button disabled={busy === "off"} onClick={() => send("off")}>
              <SymbolIcon name="stop" />
              {busy === "off" ? "Stopping…" : "Stop pump"}
            </button>
          </div>
        ) : (
          <p>Viewer access · only operators and admins can control the pump.</p>
        )}
        {canWrite && max && !valid && <p>Enter a duration from 1 to {max} seconds.</p>}
        <p role="status">
          {command && (
            <>
              <SymbolIcon name={command.state === "failed" ? "warning" : "water_pump"} /> Command ·{" "}
              {command.type?.replace("_", " ")} ·{" "}
              {pending(command)
                ? "Awaiting confirmation"
                : command.state === "acked"
                  ? "Acknowledged"
                  : command.state + " · " + (command.last_error || "No confirmation")}
            </>
          )}
        </p>
        {error && <p role="alert">{error}</p>}
      </section>
      <div className="panel rules">
        <div className="limits-heading">
          <div>
            <h2>Controller limits</h2>
            <p>One set of rules controls the shared pump across all sensor nodes.</p>
          </div>
          {user.role === "admin" && settings && !offline && !editing && (
            <button className="secondary-button" onClick={() => setEditing(true)}>
              <SymbolIcon name="tune" />
              Edit watering rules
            </button>
          )}
        </div>
        {settings && (
          <>
            <div className="limit-grid">
              {[
                ["Start below", settings.low_threshold + "%"],
                ["Stop at", settings.high_threshold + "%"],
                ["Max per run", max + " s"],
                ["Rest interval", settings.min_interval_s + " s"],
              ].map(([name, value]) => (
                <div className="tile" key={name}>
                  <span>{name}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
            {status && (
              <div className="quota">
                <div className="pair">
                  <strong>Runtime today</strong>
                  <span>
                    {status.daily_runtime_s} / {settings.daily_max_s} s
                  </span>
                </div>
                <progress
                  value={status.daily_runtime_s}
                  max={settings.daily_max_s}
                  aria-label="Daily pump runtime"
                />
              </div>
            )}
            {editing && !offline && user.role === "admin" && (
              <RuleEditor settings={settings} refresh={refresh} close={() => setEditing(false)} />
            )}
          </>
        )}
      </div>
      <IrrigationAdvice />
      <History events={events?.events} />
    </>
  );
}
