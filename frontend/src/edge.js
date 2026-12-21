export const EDGE_BUILD = import.meta.env.MODE === "edge";
const base = EDGE_BUILD ? "/api" : import.meta.env.VITE_API_URL || "/api";

export async function api(path, options = {}) {
  const response = await fetch(base + path, {
    credentials: "include",
    cache: "no-store",
    signal: AbortSignal.timeout(8500),
    ...options,
    ...(options.body && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options.body),
    }),
  });
  const body = await response.json();
  if (!response.ok) {
    if (response.status === 401 || body.error === "password_change_required") {
      window.dispatchEvent(new CustomEvent("session-reset", { detail: body.error }));
    }
    throw Object.assign(new Error(body.message || "Request failed"), {
      status: response.status,
      code: body.error,
    });
  }
  return body;
}

export function time(iso) {
  return iso
    ? new Date(iso).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "No reports yet";
}

export function plantViews({ garden, latest, status, settings }) {
  const devices = new Map((garden?.devices ?? []).map((d) => [d.uid, d]));
  const live = latest?.reading;
  if (live && (!devices.get(live.node_id)?.reading || devices.get(live.node_id).reading.ts <= live.ts)) {
    devices.set(live.node_id, { uid: live.node_id, reading: live });
  }
  return [...devices.keys()].map((uid) => {
    const r = devices.get(uid)?.reading;
    const stale = status?.nodes?.[uid]?.stale;
    const label = !r
      ? "Awaiting data"
      : stale
        ? "Stale reading"
        : r.soil_pct == null
          ? "Soil unavailable"
          : settings && status && r.soil_pct < settings.low_threshold
            ? "Below shared threshold"
            : "";
    return { name: uid, device_uid: uid, key: "node-" + uid, reading: r, label, stale };
  });
}
