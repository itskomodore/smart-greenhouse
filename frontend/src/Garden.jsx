import { Chart } from "./Insights";
import { SymbolIcon } from "./Symbol";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { time } from "./edge";
const measurements = [
  ["soil_pct", "Soil", "%"],
  ["t", "Temperature", "°C"],
  ["rh", "Humidity", "%"],
  ["light_pct", "Light", "%"],
];

function readings(r) {
  return measurements
    .filter(([key]) => r?.[key] != null)
    .map(([key, label, unit]) => [label, Number(r[key].toFixed(1)) + unit]);
}

const icons = ["water_ec", "thermostat", "humidity_percentage", "light_mode"];

export function PlantCard({ item, select, settings, refresh, updating }) {
  const r = item.reading;
  const open = () => select(item.key);
  return (
    <article className="plant-card panel">
      <header className="pair">
        <button className="node-heading" onClick={open}>
          <span className="icon-box">
            <SymbolIcon name="sensors" />
          </span>
          <span>
            <strong>{item.name}</strong>
            {item.label && (
              <span className="badge warn">
                <span className="dot" />
                {item.label}
              </span>
            )}
          </span>
        </button>
        <button className="inspect" aria-label={"Inspect " + item.name + " details"} onClick={open}>
          <SymbolIcon name="chevron_right" size={24} />
        </button>
      </header>
      {r && (
        <div className="plant-stats">
          {measurements.map(([key, label, unit], i) => {
            const value = r[key];
            if (value == null) return null;
            const soil = refresh && key === "soil_pct" && settings && item.stale === false;
            return (
              <div key={key} className={"tile " + key}>
                <div className="pair">
                  <span>
                    <SymbolIcon name={icons[i]} size={18} />
                    {label}
                  </span>
                  {soil && (
                    <small>
                      {value < settings.low_threshold
                        ? "Below start"
                        : value >= settings.high_threshold
                          ? "Stop reached"
                          : "In range"}
                    </small>
                  )}
                </div>
                <strong>
                  {Number(value.toFixed(1))}
                  {unit}
                </strong>
                {refresh && unit === "%" && <progress aria-label={label} value={value} max="100" />}
              </div>
            );
          })}
        </div>
      )}
      <footer className="pair">
        <span>{r?.ts ? (refresh ? "Last reading: " : "") + time(r.ts) : "Waiting for first reading"}</span>
        {refresh ? (
          <button className="secondary-button compact" disabled={updating} onClick={refresh}>
            {updating ? "Refreshing…" : "Refresh data"}
          </button>
        ) : (
          <button className="text-button" onClick={open}>
            Inspect node <SymbolIcon name="north_east" size={16} />
          </button>
        )}
      </footer>
    </article>
  );
}

export function Detail({ item, back, settings, water }) {
  const r = item.reading;
  const values = readings(r);
  return (
    <>
      <button className="back-button" onClick={back}>
        <ArrowLeft size={16} /> Back to plant profile
      </button>
      <div className="page-intro">
        <div>
          <h1>{item.name}</h1>
          {item.label && <p>{item.label}</p>}
          {r?.ts && <p>{time(r.ts)}</p>}
          <p>All sensor nodes share one pump and watering configuration.</p>
        </div>
      </div>
      {values.length > 0 && (
        <section className="detail-metrics">
          {values.map(([label, v]) => (
            <article key={label} className="metric-card">
              <span className="metric-label">{label}</span>
              <div className="metric-value">{v}</div>
            </article>
          ))}
        </section>
      )}
      {item.device_uid && (
        <Chart key={item.device_uid} uid={item.device_uid} timestamp={r?.ts} settings={settings} />
      )}
      <button className="text-button" onClick={water}>
        View shared pump and watering history <ChevronRight size={15} />
      </button>
    </>
  );
}
