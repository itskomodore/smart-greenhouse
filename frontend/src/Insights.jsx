import { useEffect, useState } from "react";
import { SymbolIcon } from "./Symbol";
import { api, time } from "./edge";

const metrics = {
  soil_pct: ["Soil moisture", "%"],
  t: ["Temperature", "°C"],
  rh: ["Humidity", "%"],
  light_pct: ["Light", "%"],
};

export function Summary({ status, settings, navigate }) {
  if (!status) return null;
  const state = status.pump.state;
  const stale = Object.values(status.nodes).filter((n) => n.stale).length;
  const warnings = status.alarms.filter((a) => a.severity === "warn").length;
  const cards = [
    [
      "Shared pump",
      state === "unknown" ? "Unknown" : state === "on" ? "On" : "Off",
      "water_pump",
      state === "unknown" ? "Awaiting confirmation" : status.auto_enabled ? "Automatic mode" : "Manual mode",
      "Check pump",
      "watering",
    ],
    [
      "Pump today",
      status.daily_runtime_s + " s",
      "schedule",
      settings ? "Daily limit · " + settings.daily_max_s + " s" : "Daily runtime",
      state === "on" ? "Running" : state === "off" ? "Idle" : "History",
      "watering",
    ],
    [
      "Active alerts",
      status.alarms.length,
      "notifications_active",
      stale +
        " stale node" +
        (stale === 1 ? "" : "s") +
        " · " +
        warnings +
        " warning" +
        (warnings === 1 ? "" : "s"),
      "View alerts",
      "alerts",
    ],
  ];
  return (
    <section className="overview-grid" aria-label="System summary">
      {cards.map(([label, value, icon, description, action, page]) => (
        <article className="panel kpi" key={label}>
          <header className="pair">
            <div>
              <h2>{label}</h2>
              <strong>{value}</strong>
            </div>
            <span className="icon-box">
              <SymbolIcon name={icon} size={22} />
            </span>
          </header>
          <footer className="pair">
            <span>{description}</span>
            <button onClick={() => navigate(page)}>{action}</button>
          </footer>
        </article>
      ))}
    </section>
  );
}

export function Chart({ uid, settings, timestamp }) {
  const [hours, setHours] = useState(24);
  const [preferredMetric, setMetric] = useState("soil_pct");
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]);
      const params = new URLSearchParams({ node: uid, hours });
      const response = await api("/trends?" + params, { signal }).catch(() => ({ error: true }));
      if (!controller.signal.aborted) setResult({ ...response, uid, hours });
    }
    load();
    const timer = setInterval(load, 60000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [uid, hours, timestamp]);
  const data = result?.uid === uid && result.hours === hours ? result : null;
  const available = Object.keys(metrics).filter((key) => data?.readings?.some((r) => r[key] != null));
  const metric = available.includes(preferredMetric) ? preferredMetric : available[0];
  const [label, unit] = metrics[metric] ?? ["History", ""];
  const values = (data?.readings ?? []).map((r) => r[metric]).filter((v) => v != null);
  const low = metric === "t" && values.length ? Math.floor(Math.min(...values)) - 1 : 0;
  const high = metric === "t" && values.length ? Math.ceil(Math.max(...values)) + 1 : 100;
  const span = hours * 3600000;
  const start = data?.end - span;
  const x = (t) => (520 * (Date.parse(t) - start)) / span;
  const y = (v) => (150 * (high - v)) / (high - low);
  let previous;
  const groups = [];
  for (const row of data?.readings ?? []) {
    if (row[metric] == null) {
      previous = null;
      continue;
    }
    const ts = Date.parse(row.ts);
    if (!previous || ts - previous > Math.max(settings?.stale_timeout_s ?? 900, hours * 20) * 1000)
      groups.push([]);
    groups.at(-1).push([x(row.ts), y(row[metric])]);
    previous = ts;
  }
  const runs = data?.runs ?? [];
  const count = runs.reduce((n, r) => n + r.n, 0);
  return (
    <section className="panel trend-panel">
      <div className="section-title">
        <h2>{available.length === 1 ? label : "History"}</h2>
        <div className="range-picker">
          {[6, 24, 168].map((h) => (
            <button
              key={h}
              aria-pressed={h === hours}
              className={h === hours ? "selected" : ""}
              onClick={() => setHours(h)}
            >
              {h === 168 ? "7d" : h + "h"}
            </button>
          ))}
        </div>
      </div>
      {available.length > 1 && (
        <div className="metric-switch">
          {available.map((id) => (
            <button key={id} aria-pressed={metric === id} onClick={() => setMetric(id)}>
              {metrics[id][0]}
            </button>
          ))}
        </div>
      )}
      {!data ? (
        <p>Loading history…</p>
      ) : data.error ? (
        <p role="alert">History unavailable. Retrying automatically.</p>
      ) : (
        <>
          {!values.length && <p>No measurements for this period.</p>}
          {values.length > 0 && (
            <>
              <div className="trend-plot">
                <div className="trend-labels">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <span key={i}>
                      {+(high - (i * (high - low)) / 4).toFixed(1)}
                      {unit}
                    </span>
                  ))}
                </div>
                <svg
                  viewBox="0 0 520 150"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={label + " trend, " + count + " shared pump sessions"}
                >
                  {metric === "soil_pct" && settings && (
                    <rect
                      width="520"
                      y={y(settings.high_threshold)}
                      height={y(settings.low_threshold) - y(settings.high_threshold)}
                      fill="#e7f2de"
                    />
                  )}
                  {[0, 37.5, 75, 112.5, 150].map((v) => (
                    <path key={v} d={"M0 " + v + "h520"} stroke="#dce4d6" />
                  ))}
                  {runs.map((r) => (
                    <g key={r.ts}>
                      <title>{time(r.ts) + " · " + r.n + " pump sessions"}</title>
                      <line
                        x1={x(r.ts)}
                        x2={x(r.ts)}
                        y1="0"
                        y2="150"
                        stroke="#397fa4"
                        strokeDasharray="4 3"
                        vectorEffect="non-scaling-stroke"
                      />
                      <circle cx={x(r.ts)} cy="4" r="4" fill="#397fa4" />
                    </g>
                  ))}
                  {groups.map((g, i) => (
                    <g key={i}>
                      <polyline
                        points={g.join(" ")}
                        fill="none"
                        stroke="#397149"
                        strokeWidth="2"
                        vectorEffect="non-scaling-stroke"
                      />
                      <circle cx={g.at(-1)[0]} cy={g.at(-1)[1]} r="2.5" fill="#397149" />
                    </g>
                  ))}
                </svg>
              </div>
              <div className="trend-times">
                <span>{time(start)}</span>
                <span>{time(data.end)}</span>
              </div>
            </>
          )}
          {runs.length > 0 && <p className="run-key">● Shared pump sessions · {count}</p>}
          {values.length > 0 && metric === "soil_pct" && settings && (
            <p>
              Controller thresholds · {settings.low_threshold}–{settings.high_threshold}%
            </p>
          )}
        </>
      )}
    </section>
  );
}
