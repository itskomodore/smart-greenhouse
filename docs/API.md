# Edge API contract

Supervisor-owned. Source of truth for api-agent, ui-agent, test-agent, sim.

## Auth
- `/healthz` is public. API data and SSE require a signed-in session. The browser receives an HTTP-only session cookie at login.
- Viewers read data. Operators also control the pump. Admins also change settings, calibrate sensors, and manage users. Temporary passwords must be changed before accessing greenhouse data or controls.
- State-changing requests require an `Origin` matching `PUBLIC_ORIGIN` exactly. Deployed installations use HTTPS with Caddy and an internal CA; local development uses `http://localhost:8080` on loopback.
- `POST /api/auth/login` accepts `{ username, password }` and returns `{ user }` with a session cookie. `GET /api/auth/session` returns `{ user }` for an active session. `POST /api/auth/logout` ends the current session. `POST /api/auth/password` accepts `{ current_password, new_password }` and ends all sessions for the account.
- Admins list accounts with `GET /api/users` and create them with `POST /api/users` using `{ username, role, password }`. `PATCH /api/users/:id` accepts `{ role?, disabled? }`. `POST /api/users/:id/password` accepts `{ password }` for a temporary reset.
- Errors: ALWAYS `{ "error": "<code>", "message": "<human>" }` (`409` pump refusals use `error` = refusal code, e.g. `daily_cap_reached`; `400` validation adds `"fields": { "<setting>": "<msg>" }`). Calibrate `409` codes: `no_recent_reading` (latest raw older than 60 s), `dry_equals_wet`.
- Account errors include `401 unauthorized`, `403 forbidden`, `403 invalid_origin`, `403 password_change_required`, `409 account_conflict`, `429 rate_limited`, and `503 auth_unavailable`. Other `503` codes include `db_unavailable | controller_busy | controller_unavailable | too_many_clients`. `/api/readings` buckets to about 1000 points over the newest 5000 rows.
- `/api/status` carries no reading values; clients take values from `/api/latest` and SSE `reading`.

## CoAP (sensor ingest) — UDP `COAP_PORT`
| Method/Path | Behaviour |
|---|---|
| `POST` or `PUT /sensor` | JSON `{"t":23.41,"rh":55.20,"light":812,"soil":1530}` (+ optional `"id":"node-a"`). Valid → store, reply `2.04 Changed` (PUT) / `2.01 Created` (POST). Invalid → `4.00` + short text. Unsupported content → `4.15`. Never throws. |
| `GET /health` | `2.05` JSON `{"ok":true,"db":bool,"uptime_s":n}` |

Validation: object; `t` number −40..85; `rh` number 0..100; `light`,`soil` integer 0..4095; `id` optional string `^[A-Za-z0-9_.:-]{1,64}$`; unknown keys ignored; payload ≤ 256 B.
`node_id = id ?? CoAP source address`. `ts` = server receipt time (ISO UTC).
`soil_pct = clamp((dry−soil)/(dry−wet)·100, 0, 100)`, `light_pct = light/4095·100`. Dry/wet from settings.

## Actuator

The [actuator firmware](../firmware/actuator/README.md) serves IPv6 CoAP on UDP
5684. The edge adapter lives in `edge/src/actuator/adapter.ts`.
```
PUT /pump   {"cmd":"on","max_s":60,"id":"<uuid>","exp":"<ISO>"}   → 2.04 {"id":"<uuid>","pump":"on","remaining_s":60}
PUT /pump   {"cmd":"off","id":"<uuid>","exp":"<ISO>"}              → 2.04 {"id":"<uuid>","pump":"off"}
GET /pump                                                          → 2.05 {"id":null|"<uuid>","pump":"on|off","remaining_s":n}
```
`exp` is a UTC timestamp in the format emitted by `Date.toISOString()`.
New commands at or past `exp` get `4.08` without changing the output. ON
requires integer `max_s` from 1 to 600, enforced by a local timer. The output
starts off at boot. A duplicate ID returns the cached command reply without
reapplying it. Use GET for current output and remaining time.

The actuator persists command IDs across reset. It retains up to 64 records,
reclaiming expired entries as needed. A new PUT gets `5.03` if the actuator
cannot validate expiry or record the command. A valid OFF can still drive
the output low if recording fails.

## HTTP

### GET /api/latest
`{ "reading": Reading|null, "age_s": number|null, "nodes": { "<node_id>": "<iso last seen>" } }`

### GET /api/readings?from=<iso>&to=<iso>&limit=<n>&node_id=
Default last 24 h, `limit` default 1000, max 5000. Ascending `ts`. Server downsamples (time-bucket avg) when range yields > limit rows. → `{ "readings": Reading[] }`

### GET /api/events?limit=10
→ `{ "events": IrrigationEvent[] }` newest first (max 100).

### GET /api/irrigation/advice

Returns the Pi's cached advice. The endpoint is read-only and sends `Cache-Control: no-store`.

```
{ "mode": "disabled|observe|enabled",
  "forecast_status": "disabled|unavailable|fresh|stale",
  "forecast_fetched_at": iso|null,
  "recommendation": "threshold|defer",
  "reason": str, "defer_until": iso|null, "evaluated_at": iso|null }
```

In `observe` mode, a `defer` recommendation shows what the weather rule would do while automatic irrigation follows the threshold rules. In `enabled` mode, the controller can defer an otherwise eligible automatic start until `defer_until`. The controller rechecks eligibility on each tick.

### GET /api/status
```
{ "now": iso, "uptime_s": n,
  "pump": { "state": "on|off|unknown", "since": iso|null, "command": Command|null },
  "nodes": { "<id>": { "last_seen": iso, "age_s": n, "stale": bool } },
  "alarms": Alarm[],
  "db": bool, "auto_enabled": bool,
  "daily_runtime_s": n,
  "network": { "coap_port": n, "thread_iface": "wpan0", "thread_iface_present": bool,
               "thread": [{ "address": str, "kind": "ula|global|link-local", "coap_url": str }],
               "lan": [{ "address": str, "kind": "ipv4", "coap_url": str }] } | null }
```

### POST /api/pump 🔒
Body `{ "cmd":"on", "duration_s": 30 }` or `{ "cmd":"off" }`.
API clamps `duration_s` to integer 1..`max_run_s` before calling the controller (`400` if not a number). Controller refuses with `409 { error: <code>, message }` (codes: `manual_pending`, `run_active`, `pump_on`, `daily_cap_reached`). `off` always allowed.
Pump state unknown: `on` is QUEUED (still `202`, Command `pending`) until the controller has queried the pump; it ends `failed` with `last_error: "refused: <reason>"` if rules refuse (e.g. sensor stale, min interval) or `expired` if the pump state is not resolved in time. Optional `id` (uuid) body field = idempotency key; same id returns the same Command, no resend.
Body is strict (unknown keys → `400`; `duration_s` finite number). `cmd:on` only: `429 {error:'rate_limited'}` + `Retry-After` beyond a 5-request burst (refill 1 per 2 s); `503 {error:'db_unavailable'}` while the DB is down. `off` is never rate-limited or refused for DB state.
Optional query `?wait_ms=N` (integer 0..5000, default 0). The API waits up to N ms for the command to settle (acked/failed/expired) and returns `200 { "command": Command, "duplicate": bool, "pump": PumpState }` with the final state; if it has not settled in time it returns `202` as below. Only the HTTP request waits: controller, retries and safety limits are unaffected, and a client disconnect cancels nothing. Invalid `wait_ms` → `400`.
→ `202 { "command": Command, "duplicate": bool }` within 2 s (when `wait_ms` is 0 or on timeout); state via `/api/status` and SSE.

### GET /api/settings → `Settings`
### PUT /api/settings 🔒
Partial `Settings`. Validate: `0≤low<high≤100`, `max_run_s 1..600`, `daily_max_s ≥ max_run_s`, `min_interval_s ≥ 0`, `command_expiry_s 5..300`, `command_max_retries 1..5`, `stale_timeout_s 60..86400`, `soil_dry_raw != soil_wet_raw`, ints in 0..4095. → `200 Settings`. Publishes SSE `settings`.

### POST /api/calibrate/{dry|wet} 🔒
Captures latest raw soil reading (must be < 60 s old, else `409`) into `soil_dry_raw` / `soil_wet_raw`. Rejects if result makes dry==wet. → `200 { "soil_dry_raw":n, "soil_wet_raw":n, "captured_raw":n }`.

### GET /api/stream (SSE)
`text/event-stream`, heartbeat comment every 15 s. Events (`event: <type>`, `data: <json>`): `reading`, `pump`, `event`, `alarms`, `settings` (shapes in `src/types.ts` `SseEvent`). Sends snapshot (`pump`, `alarms`) on connect. Max 20 clients.

### GET /healthz
`200 {"ok":true}` for systemd/monitoring (no auth).

### Static
`/` serves `DASHBOARD_DIR` (SPA fallback to `index.html`). Hashed assets cached; `index.html` no-cache.
