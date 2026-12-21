import { Chart } from "./Insights";
import { ArrowLeft, ChevronRight, Droplets, Sun, Thermometer } from "lucide-react";
import { time } from "./edge";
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
          <p>Sensor readings inform the shared watering controller. This node does not have its own pump or configuration.</p>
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
