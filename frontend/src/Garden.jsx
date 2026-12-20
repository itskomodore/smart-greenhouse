import { useState, useEffect } from "react";
import { ArrowLeft, ChevronRight, Droplets, Sun, Thermometer, X } from "lucide-react";
import { api, time } from "./edge";
import plant from "./assets/plant.jpg";
import basil from "./assets/basil.jpg";
import monstera from "./assets/monstera.jpg";
import rosemary from "./assets/rosemary.jpg";

function imageFor(p) {
  const text = (p.name + " " + p.species).toLowerCase();
  if (text.includes("basil")) return basil;
  if (text.includes("monstera")) return monstera;
  if (text.includes("rosemary")) return rosemary;
  return plant;
}
const display = (n, unit = "%") => (n == null ? "—" : Number(n.toFixed(1)) + unit);

export function PlantCard({ item, select }) {
  const r = item.reading;
  return (
    <button className="plant-card" onClick={() => select(item.key)}>
      <div className="plant-image" style={{ backgroundImage: "url(" + imageFor(item) + ")" }}>
        {item.label && <span className="plant-badge">{item.label}</span>}
      </div>
      <div className="plant-card-content">
        <span className="plant-name">
          <strong>{item.name}</strong>
          <small>
            {[item.location, item.species].filter(Boolean).join(" · ") || item.device_uid || "Unassigned"}
          </small>
        </span>
        <ChevronRight size={17} />
        <div className="plant-stats">
          <span>
            <Droplets size={14} />
            {display(r?.soil_pct)}
            <small>MOISTURE</small>
          </span>
          <span>
            <Sun size={14} />
            {display(r?.light_pct)}
            <small>LIGHT</small>
          </span>
          <span>
            <Thermometer size={14} />
            {display(r?.t, "°C")}
            <small>TEMP</small>
          </span>
        </div>
        <small className="report-time">{time(r?.ts)}</small>
      </div>
    </button>
  );
}

export function PlantEditor({ initial, garden, close, saved }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const available = garden.devices.filter(
    (d) => !garden.plants.some((p) => p.id !== initial.id && p.device_uid === d.uid),
  );
  async function save(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = { ...Object.fromEntries(form), device_uid: form.get("device_uid") || null };
    setBusy(true);
    try {
      const path = "/garden" + (initial.id ? "/" + initial.id : "");
      await api(path, confirm ? { method: "DELETE" } : { method: initial.id ? "PUT" : "POST", body });
      saved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop">
      <section className="modal" role="dialog" aria-modal="true" aria-label="Plant details">
        <div className="modal-heading">
          <h2>{initial.id ? "Edit plant" : "Add a plant"}</h2>
          <button className="icon-button" aria-label="Close" onClick={close}>
            <X size={19} />
          </button>
        </div>
        <form className="modal-form" onSubmit={save}>
          {confirm ? (
            <p>Remove {initial.name} from your garden? Sensor history will be kept.</p>
          ) : (
            <>
              <label>
                Name
                <input
                  name="name"
                  autoFocus
                  required
                  maxLength="80"
                  defaultValue={initial.id ? initial.name : ""}
                />
              </label>
              <label>
                Species
                <input name="species" maxLength="100" defaultValue={initial.species} />
              </label>
              <label>
                Location
                <input name="location" maxLength="100" defaultValue={initial.id ? initial.location : ""} />
              </label>
              <label>
                Sensor node
                <select name="device_uid" defaultValue={initial.device_uid || ""}>
                  <option value="">Assign later</option>
                  {available.map((d) => (
                    <option key={d.uid}>{d.uid}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="primary-button" disabled={busy}>
            {confirm ? "Confirm removal" : "Save plant"}
          </button>
          {initial.id && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => setConfirm(!confirm)}
            >
              {confirm ? "Cancel" : "Remove plant"}
            </button>
          )}
        </form>
      </section>
    </div>
  );
}

function Chart({ uid, timestamp, settings }) {
  const [hours, setHours] = useState(24);
  const [series, setSeries] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const end = Date.now();
    const start = end - hours * 3600000;
    const params = new URLSearchParams({
      node_id: uid,
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
      limit: 1000,
    });
    api("/readings?" + params, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]) })
      .then(({ readings }) => {
        if (!controller.signal.aborted) setSeries({ readings, start, end, hours });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSeries({ error: true, hours });
      });
    return () => controller.abort();
  }, [uid, timestamp, hours]);
  const loading = series?.hours !== hours;
  const groups = [];
  let previous;
  for (const row of series?.readings ?? []) {
    const t = Date.parse(row.ts);
    if (row.soil_pct == null) {
      previous = undefined;
      continue;
    }
    if (!previous || t - previous > (settings?.stale_timeout_s ?? 900) * 1000) groups.push([]);
    const x = ((t - series.start) / (series.end - series.start)) * 520;
    groups.at(-1).push({ x, y: 126 - row.soil_pct * 1.26 });
    previous = t;
  }
  return (
    <section className="panel soil-panel">
      <div className="panel-heading">
        <h2>Soil moisture</h2>
        <div className="range-picker">
          {[6, 24, 168].map((n) => (
            <button key={n} className={hours === n ? "selected" : ""} onClick={() => setHours(n)}>
              {n === 168 ? "7d" : n + "h"}
            </button>
          ))}
        </div>
      </div>
      {loading ? (
        <p>Loading history…</p>
      ) : series.error ? (
        <p role="alert">History unavailable.</p>
      ) : !groups.length ? (
        <p>No soil measurements in this period.</p>
      ) : (
        <div className="chart chart-detailed">
          <div className="chart-axis">
            <span>100</span>
            <span>75</span>
            <span>50</span>
            <span>25</span>
            <span>0</span>
          </div>
          <svg
            viewBox="0 0 520 126"
            role="img"
            aria-label="Soil moisture percent"
            preserveAspectRatio="none"
          >
            {settings && (
              <rect
                width="520"
                y={126 - settings.high_threshold * 1.26}
                height={(settings.high_threshold - settings.low_threshold) * 1.26}
                fill="#edf4e9"
              />
            )}
            {groups.map((g, i) => (
              <g key={i}>
                <polyline
                  points={g.map((p) => p.x + "," + p.y).join(" ")}
                  fill="none"
                  stroke="#487452"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
                <circle cx={g.at(-1).x} cy={g.at(-1).y} r="2.4" fill="#b8794e" />
              </g>
            ))}
          </svg>
          <div className="chart-times">
            <span>{time(series.start)}</span>
            <span>{time(series.end)}</span>
          </div>
        </div>
      )}
      {settings && (
        <p>
          Controller thresholds · {settings.low_threshold}–{settings.high_threshold}%
        </p>
      )}
    </section>
  );
}

export function Detail({ item, back, edit, settings, water }) {
  const r = item.reading;
  return (
    <>
      <button className="back-button" onClick={back}>
        <ArrowLeft size={16} /> Back to garden
      </button>
      <div className="detail-photo" style={{ backgroundImage: "url(" + imageFor(item) + ")" }} />
      <div className="page-intro">
        <div>
          <span className="eyebrow">
            {item.device_uid || "Unassigned"} · {time(r?.ts)}
          </span>
          <h1>{item.name}</h1>
          <p>{[item.species, item.location, item.label].filter(Boolean).join(" · ")}</p>
        </div>
        {edit && (
          <button className="text-button" onClick={() => edit(item)}>
            {item.id ? "Edit plant" : "Assign plant"}
          </button>
        )}
      </div>
      <section className="detail-metrics">
        {[
          ["Moisture", display(r?.soil_pct)],
          ["Light", display(r?.light_pct)],
          ["Temperature", display(r?.t, "°C")],
          ["Humidity", display(r?.rh)],
        ].map(([label, v]) => (
          <article key={label} className="metric-card">
            <span className="metric-label">{label}</span>
            <div className="metric-value">{v}</div>
          </article>
        ))}
      </section>
      {item.device_uid && (
        <Chart key={item.device_uid} uid={item.device_uid} timestamp={r?.ts} settings={settings} />
      )}
      <button className="text-button" onClick={water}>
        View shared pump and watering history <ChevronRight size={15} />
      </button>
    </>
  );
}
