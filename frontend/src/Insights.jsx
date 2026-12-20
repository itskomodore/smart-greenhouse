import { useEffect, useState } from "react";
import { Activity, Bell, Clock, ChartSpline } from "lucide-react";
import { api, time } from "./edge";

const metrics = {
  soil_pct: ["Soil moisture", "%"],
  t: ["Temperature", "°C"],
  rh: ["Humidity", "%"],
  light_pct: ["Light", "%"],
};

export function Summary({ status, navigate }) {
  const nodes = Object.values(status?.nodes ?? {});
  const cards = [
    [
      Activity,
      "Fresh sensors",
      status ? nodes.filter((n) => !n.stale).length + " / " + nodes.length : "—",
      "devices",
    ],
    [Clock, "Pump today", status ? status.daily_runtime_s + " s" : "—", "watering"],
    [Bell, "Active alerts", status?.alarms.length ?? "—", "alerts"],
    [ChartSpline, "Analytics", "Trends ↗", "analytics"],
  ];
  return (
    <div className="overview-grid">
      {cards.map(([Icon, label, value, page]) => (
        <button key={page} onClick={() => navigate(page)}>
          <Icon size={17} />
          {label}
          <strong>{value}</strong>
        </button>
      ))}
    </div>
  );
}

export function Health({ status }) {
  const [sync, setSync] = useState(null);
  useEffect(() => {
    let active = true;
    const update = () =>
      api("/sync-health")
        .catch(() => null)
        .then((s) => {
          if (active) setSync(s);
        });
    update();
    const timer = setInterval(update, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  const net = status?.network;
  const rows = [
    [
      "Edge uptime",
      status && Math.floor(status.uptime_s / 3600) + "h " + Math.floor((status.uptime_s / 60) % 60) + "m",
    ],
    ["Database", status && (status.db ? "Online" : "Buffering")],
    ["CoAP port", net?.coap_port],
    ["Thread interface", net && (net.thread_iface_present ? "Present" : "Absent")],
    [
      "Cloud sync",
      status &&
        sync &&
        (!sync.enabled ? "Disabled" : sync.failed ? "Retrying" : sync.last_ack ? "Acknowledged" : "Waiting"),
    ],
    ["Pending events", status && sync?.pending],
    ["Last Cloud ACK since startup", status && sync?.last_ack && time(sync.last_ack)],
    ["Active alerts", status?.alarms.length],
  ];
  return (
    <div className="health-grid">
      {rows.map(([label, value]) => (
        <div key={label}>
          {label}
          <strong>{value ?? "—"}</strong>
        </div>
      ))}
    </div>
  );
}

export function Analytics({ plants, settings }) {
  const nodes = plants.filter((p) => p.device_uid);
  const [id, select] = useState("");
  const chosen = nodes.find((p) => p.device_uid === id) ?? nodes[0];
  if (!chosen) return <p>Waiting for a sensor to report.</p>;
  return (
    <>
      <label className="node-picker">
        Sensor
        <select value={chosen.device_uid} onChange={(e) => select(e.target.value)}>
          {nodes.map((p) => (
            <option key={p.key} value={p.device_uid}>
              {p.name === p.device_uid ? p.name : p.name + " · " + p.device_uid}
            </option>
          ))}
        </select>
      </label>
      <Chart uid={chosen.device_uid} settings={settings} timestamp={chosen.reading?.ts} />
    </>
  );
}

export function Chart({ uid, settings, timestamp }) {
  const [hours, setHours] = useState(24);
  const [metric, setMetric] = useState("soil_pct");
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
  const [label, unit] = metrics[metric];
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
        <h2>{label}</h2>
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
      <div className="metric-switch">
        {Object.entries(metrics).map(([id, [name]]) => (
          <button key={id} aria-pressed={metric === id} onClick={() => setMetric(id)}>
            {name}
          </button>
        ))}
      </div>
      {!data ? (
        <p>Loading history…</p>
      ) : data.error ? (
        <p role="alert">History unavailable. Retrying automatically.</p>
      ) : (
        <>
          {values.length > 0 ? (
            <p>
              Interval averages · Low {Math.min(...values).toFixed(1)}
              {unit} · Mean {(values.reduce((a, b) => a + b, 0) / values.length).toFixed(1)}
              {unit} · High {Math.max(...values).toFixed(1)}
              {unit}
            </p>
          ) : (
            <p>No measurements for this period.</p>
          )}
          {(values.length > 0 || runs.length > 0) && (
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
          <p className="run-key">
            ● Shared pump sessions · {count}
            {runs.length > 0 ? " · Latest interval " + time(runs.at(-1).ts) : ""}
          </p>
          {metric === "soil_pct" && settings && (
            <p>
              Controller thresholds · {settings.low_threshold}–{settings.high_threshold}%
            </p>
          )}
        </>
      )}
    </section>
  );
}
