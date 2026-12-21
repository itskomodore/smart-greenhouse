import { useState } from "react";
import { SymbolIcon } from "./Symbol";
import { time } from "./edge";

const levels = { all: "All", critical: "Critical", warn: "Warning" };
const icons = { sensor_stale: "sensors_off", actuator_state_unknown: "help" };
const titles = {
  sensor_stale: "Stale telemetry",
  actuator_state_unknown: "Shared pump status unknown",
  pump_failed: "Pump command failed",
  actuator_unreachable: "Actuator unreachable",
  daily_cap_reached: "Daily watering limit reached",
  db_down: "Database unavailable",
  soil_jump_ignored: "Sudden change in soil moisture",
};

export function Alerts({ alarms, ready, compact = false, navigate }) {
  const [level, setLevel] = useState("all");
  const matching = (key) => alarms.filter((a) => key === "all" || a.severity === key);
  const rows = compact
    ? [...alarms].sort((a, b) => Date.parse(b.since) - Date.parse(a.since)).slice(0, 4)
    : matching(level);
  return (
    <section className={compact ? "feed" : "alerts-page"}>
      {compact ? (
        <div className="section-title">
          <h2>Recent alerts</h2>
          <button className="text-button" onClick={() => navigate("alerts")}>
            All alerts <SymbolIcon name="north_east" size={16} />
          </button>
        </div>
      ) : (
        <div className="section-title">
          <div className="page-intro">
            <h1>Alerts</h1>
            <p>Active sensor timeouts and actuator communication faults requiring attention.</p>
          </div>
          <div className="pill-tabs" role="group" aria-label="Filter alerts by severity">
            {Object.entries(levels).map(([id, label]) => (
              <button key={id} onClick={() => setLevel(id)} aria-pressed={level === id}>
                {label} ({matching(id).length})
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="panel alarm-list">
        {!rows.length && (
          <p>
            {!ready
              ? "Waiting for alarm status."
              : level === "all"
                ? "No active alerts."
                : "No alerts at this severity."}
          </p>
        )}
        {rows.map((a) =>
          compact ? (
            <button key={a.code} className={"feed-row " + a.severity} onClick={() => navigate("alerts")}>
              <span className="dot" />
              <span>
                <span className="pair">
                  <strong>{titles[a.code] ?? a.code}</strong>
                  <time dateTime={a.since}>
                    {new Date(a.since).toLocaleDateString([], { month: "short", day: "numeric" })}
                  </time>
                </span>
                <span className="alarm-message">{a.message}</span>
              </span>
            </button>
          ) : (
            <article className={"alarm-row " + a.severity} key={a.code}>
              <span className="icon-box">
                <SymbolIcon name={icons[a.code] ?? (a.severity === "critical" ? "error" : "warning")} />
              </span>
              <div>
                <strong>{a.message}</strong>
                <small>
                  {a.code} · {time(a.since)}
                </small>
              </div>
              <span className="badge">
                <span className="dot" />
                {levels[a.severity]}
              </span>
            </article>
          ),
        )}
      </div>
    </section>
  );
}
