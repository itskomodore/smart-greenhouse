# Smart greenhouse: operator and developer guide

A small, offline-first irrigation controller. Soil and climate sensors on a Thread mesh report to a
Raspberry Pi 4 (2 GiB). The Pi decides when to run a pump, keeps the history, and serves a LAN
dashboard. Read this file first. Contracts live in `docs/API.md` (supervisor-owned); design
decisions live in `docs/adr/`.

Contents: architecture · offline-first · quickstart (dev) · install and deploy · ops runbook ·
calibration · safety model · swapping the actuator adapter · limitations · ADR index.

---

## 1. Architecture

```
  Sensor nodes (ESP32-C6, Thread, sleepy)              Raspberry Pi 4, 2 GiB, Raspberry Pi OS
 ┌────────────────────┐                     ┌──────────────────────────────────────────────────┐
 │ t, rh, light, soil │  CoAP UDP :5683     │  OTBR (Thread border router, already installed)  │
 │ POST /sensor (JSON)│ ───────────────────▶│     │ IPv6 to the Thread mesh (wpan0)            │
 └────────────────────┘                     │     ▼                                            │
                                            │  ┌──────────── greenhouse-edge (systemd) ───────┐ │
  Browser on LAN ── HTTP :8080 ────────────▶│  │ CoAP ingest ─▶ validate, normalise ─┐        │ │
   (dashboard SPA, REST, SSE /api/stream)   │  │ HTTP API + SSE + static dashboard   │        │ │
   ◀──── live readings, pump state, alarms ─│  │                                     ▼        │ │
                                            │  │ controller ─▶ rules engine decide() (pure)   │ │
                                            │  │   │  command lifecycle: persist, send, retry  │ │
                                            │  │   │  (3 tries, expiry, idempotent id)        │ │
                                            │  │   ├─▶ buffered repo ─▶ SQLite                 │ │
                                            │  │   │      └ in-memory ring when DB is down    │ │
                                            │  │   └─▶ actuator adapter ─ CoAP PUT /pump ──┐  │ │
                                            │  └──────────────────────────────────────────┼──┘ │
                                            │  SQLite (local)                              │    │
                                            └──────────────────────────────────────────────┼────┘
                                                                                           ▼
                                                              ESP32-C6 pump actuator
                                                              own max_s timer, idempotent ids, boots OFF
```

Data path: reading → `soil_pct` (calibrated) → `reading` SSE + DB → rules tick (1 s) → decision →
command (persisted first) → actuator. Every decision carries a human-readable reason and lands in
`irrigation_events` and the event feed.

Process and memory: one Node process (`dist/main.js`), `--max-old-space-size=160`, systemd
`MemoryMax=300M`. Steady RSS target is under 200 MB. No Docker. Everything runs under systemd.

In `edge/src`, `modules/` groups sensors, irrigation, accounts, settings and weather. `integrations/` contains the actuator adapter and Cloud gateway. `infrastructure/` provides shared SQLite, HTTP, CoAP, clock, bus and logging. `main.ts` wires them together. Sprout lives in `frontend/`, the classic dashboard in `edge/dashboard/` and the sensor simulator in `sim/`.

---

## 2. Offline-first

The greenhouse must keep watering safely with no internet, and it must keep running with the
database down for a while. Concretely:

- **No cloud dependency in the control path.** Rules, actuation, dashboard and history are all
  local. `CLOUD_ENABLED=false` is the default. See the [Cloud setup](../README.md#local-cloud-monitor).
- **Database down:** readings go to a bounded in-memory ring (`DB_BUFFER_MAX`, oldest dropped with a
  warning) and are flushed in order on recovery. New irrigation starts are refused. Pump OFF still
  works (manual, shutdown, recovery). The DB is probed every 5 s.
- **Restart mid-run:** on boot the pump state is UNKNOWN. The service sends a safe OFF if it finds an
  open irrigation event, a pump-on record, or an unreadable DB, and then closes the open event.
- **Actuator unreachable:** commands retry (3 attempts with backoff), then fail visibly. The
  actuator's own `max_s` timer is the last line.

Both dashboards serve local images, scripts, styles and fonts. Running Edge on the LAN works offline.
Installation and upgrades need network access for apt, NodeSource and any uncached npm and pnpm packages.

---

## 3. Quickstart (development)

Use Node 22.13 or newer, npm and pnpm via Corepack (`corepack enable pnpm`).
SQLite is built into Node. `jq` is optional for the runbook.

### 3.2 Edge service

```sh
npm --prefix frontend ci
cd edge
pnpm install --frozen-lockfile
cp .env.example .env            # optional local settings
pnpm dev                        # builds dashboard, runs migrations, starts CoAP :5683 and HTTP :8080
```

Create the first administrator from `edge/` with `pnpm exec tsx src/infrastructure/database/manage-users.ts bootstrap`. The command loads the same local configuration as Edge and respects any `DB_PATH` exported in the shell. Passwords are prompted without echo. The `.env` file is gitignored.

Open Sprout at `http://localhost:8080/`. The Edge dashboard link opens `/classic/` for
calibration, pump controls, settings and accounts. Both UIs share the Edge login.
While Edge is running, `cd edge && pnpm build:dashboard` rebuilds both UIs.
Reload the page to see changes. Run `pnpm typecheck && pnpm test` from `edge/`
to check both edge and dashboard. `pnpm build` outputs `dist/main.js` and
`dist/dashboard` and packages the SQLite migrations. The static asset directory defaults
to `dist/dashboard` and can be overridden with `DASHBOARD_DIR`.

### 3.3 Mock actuator

The real pump driver is not needed for development. The mock speaks the actuator CoAP API and
keeps the same rules (same id returns the same reply, `exp` in the past is rejected, `max_s` is a
hard timer).

```sh
cd edge
pnpm mock-actuator              # binds MOCK_COAP_HOST:MOCK_COAP_PORT (127.0.0.1:5684 by default)
```

Adverse knobs for testing retries and idempotency: `MOCK_DROP_RATE=0.3`, `MOCK_NEVER_ACK=1`,
`MOCK_DELAY_MS=2000`. Set them on the mock's environment, not the edge's.

### 3.4 Sensor simulator

```sh
cd sim
pnpm install
pnpm sim --help
pnpm sim --id node-a --interval 5                       # plausible values, every 5 s
pnpm sim --mode drying --interval 1 --count 200         # soil dries, then "irrigated" reset
pnpm sim --mode stuck --interval 5                      # identical values, stale check
pnpm sim --mode garbage --count 50 --interval 0.2 --seed 42   # malformed traffic
pnpm sim --rate 50 --count 500                          # 50 msg/s burst
```

The sim targets `127.0.0.1:5683` by default (`--host`, `--port` to change). Expected replies are
`2.04`/`2.01` for valid data and `4.00`/`4.15` for garbage.

---

## 4. Install and deploy (Raspberry Pi OS)

Prerequisites: Raspberry Pi 4 with 2 GiB, Raspberry Pi OS (64-bit, Bookworm or later), systemd,
internet for the first install, OTBR already working, and the repo checked out on the Pi.

```sh
git clone <repo> ~/smart-greenhouse && cd ~/smart-greenhouse
sudo ./deploy/install.sh --http-host 192.168.1.50 --actuator-host 192.168.1.60
```

- `--http-host`: the Pi's LAN IPv4 for HTTPS. If omitted, the installer preserves the previous HTTPS origin or detects the address from the default route. Edge listens only on loopback.
- `--actuator-host`: the pump driver's address. Without it, `ACTUATOR_HOST` stays `127.0.0.1`,
  where nothing listens, so pump commands fail safely.
- `--with-mock-actuator`: installs and starts a FAKE pump on loopback. Never use it with a real
  pump. Use it only for a bench test.

The installer sets up apt packages, NodeSource Node LTS (`NODE_MAJOR`, default 24), npm,
pnpm via Corepack, the `greenhouse` user, `/etc/greenhouse/edge.env` (0600, root) and SQLite storage.
It runs `npm ci` in `frontend/` and a frozen pnpm install in `edge/` as the invoking user.
It builds and checks the server and both entry pages before stopping Edge. It stages the compiled
output and production dependencies under `/opt/greenhouse`, runs migrations, installs the units
and journald drop-in and starts the services. No frontend service is required.

After `/healthz` succeeds, the installer checks that HTTPS serves the installed HTML at
`https://<pi-lan-ip>/` and `https://<pi-lan-ip>/classic/`. A custom `DASHBOARD_DIR` skips
these two checks. To switch to the bundled UIs, set `DASHBOARD_DIR=/opt/greenhouse/edge/dist/dashboard`
in `/etc/greenhouse/edge.env` and restart `greenhouse-edge`.

It is idempotent. Re-run it after `git pull` to upgrade. It refuses to run as a non-root user. It
never prints a secret. An existing legacy `DATABASE_URL` is preserved in `/etc/greenhouse/edge.env`.
The installer adds missing keys and migrates the old dashboard path to the integrated build. It preserves custom dashboard paths and existing credentials. If a legacy `DATABASE_URL` exists and the SQLite target does not, it copies a PostgreSQL snapshot into SQLite. If import fails, installation stops and the PostgreSQL data remains intact. Users keep their passwords and sign in again after the import. The importer refuses to overwrite an existing target.

For a local import, stop Edge, set `DATABASE_URL` and `DB_PATH`, then run `pnpm -C edge import:postgres`. The production default is `/var/lib/greenhouse-edge/greenhouse.sqlite`. Custom paths must be writable by `greenhouse` and permitted by systemd hardening.

### HTTPS and first administrator

The installer runs an isolated `greenhouse-caddy` service with its own configuration and internal
CA. It does not modify an existing Caddy configuration; port 443 must be available. Edge binds
`127.0.0.1` and `PUBLIC_ORIGIN` is the exact HTTPS address printed by the installer. If the Pi's
address changes, rerun the installer with `--http-host` and use that address in the browser.
An upgrade moves a previous LAN HTTP listener to loopback after validating the proxy configuration.

Copy `/var/lib/greenhouse-caddy/caddy/pki/authorities/local/root.crt` to each trusted client using
a secure channel, then install it as a trusted CA using that device's OS/browser instructions.
Open `https://<pi-lan-ip>/`; the certificate must match that address. Keep the CA private key on
the Pi and never distribute it. Initial installation and package upgrades require Internet access;
existing HTTPS, authentication, monitoring, and irrigation work without Internet access.

Create the initial administrator from the Pi console using the bootstrap command in section 5.6,
then sign in. The password must be 5–128 characters. The CLI prompts without echo.

### 4.1 Layout on the Pi

| Path | Owner | Mode | Contents |
|---|---|---|---|
| `/opt/greenhouse/edge` | root | 0755 | `dist/`, `node_modules/` (prod), `package.json`, lockfile |
| `/opt/greenhouse/edge/dist/dashboard` | root | 0755 | dashboard build, served by edge by default |
| `/etc/greenhouse/edge.env` | root | 0600 | edge settings; legacy `DATABASE_URL` may contain a secret |
| `/var/lib/greenhouse-edge/greenhouse.sqlite` | greenhouse | 0600 | SQLite database (default) |
| `/etc/systemd/system/greenhouse-edge.service` | root | 0644 | the unit |
| `/etc/systemd/journald.conf.d/greenhouse.conf` | root | 0644 | journal caps |

### 4.2 Timezone (matters for the daily cap)

The daily irrigation cap (`daily_max_s`) counts runtime since **local midnight** of the server.
The edge uses the OS timezone. The unit does not set `TZ`. Check and set it on the Pi:

```sh
timedatectl                                    # shows "Time zone"
sudo timedatectl set-timezone Europe/Berlin    # use your Area/City
sudo systemctl restart greenhouse-edge         # Node reads the zone at start
```

A wrong timezone shifts the daily budget reset. It does not weaken the limit itself. The installer
prints the current zone at the end.

### 4.3 Firewall (examples only, not applied)

The installer does not touch firewall rules. Ports to allow:

- TCP `HTTP_PORT` (8080) from the LAN only: dashboard, REST, SSE.
- UDP `COAP_PORT` (5683) from the Thread side only: sensor ingest.
- Nothing else inbound. The actuator link is outbound.

```sh
sudo apt install -y ufw
# verify SSH access before enabling, or you will lock yourself out
sudo ufw allow OpenSSH
sudo ufw allow from 192.168.1.0/24 to any port 8080 proto tcp     # LAN only
sudo ufw allow in on wpan0 to any port 5683 proto udp              # Thread side only
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw enable
```

Check the interface name first (`ip -br link`). `wpan0` is the usual OTBR Thread interface. The
Thread side may route its traffic through a different interface. Confirm by sending a test packet
from a sensor (`sim` from a Thread node) and watching `ufw` logs. Also make sure `ufw` IPv6 is on
in `/etc/default/ufw` (`IPV6=yes`), or the CoAP rule will not match.

### 4.4 Units

- `greenhouse-edge.service`: runs as `greenhouse`, `Restart=always`, `RestartSec=2`,
  `After=network-online.target`. `TimeoutStopSec=25` leaves room for the app's
  20 s shutdown limit (pump OFF). `MemoryMax=300M`, `NODE_OPTIONS=--max-old-space-size=160`.
  Hardened: `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, no
  capabilities, and an address-family allow-list. `MemoryDenyWriteExecute` is off on purpose
  because V8's JIT needs it.
- `greenhouse-mock-actuator.service`: optional, disabled by default, loopback only.
- Journald drop-in: `SystemMaxUse=200M`, `MaxRetentionSec=30day`. This keeps the SD card from
  filling with logs.

---

## 5. Ops runbook

Run health checks on the Pi. API data requires a signed-in session; use the dashboard over HTTPS.

### 5.1 Status

```sh
systemctl status greenhouse-edge --no-pager
curl -s http://127.0.0.1:8080/healthz                          # {"ok":true}
```

Health signals to watch: `db: false` in `/api/status` (DB down, starts refused); `nodes.*.stale: true`
(sensor silent past `stale_timeout_s`); any alarm in `alarms`.

### 5.2 Logs

Logs are pino JSON. journald stores each line in its `MESSAGE` field.

```sh
journalctl -u greenhouse-edge -n 200 -o cat              # the JSON lines, readable
journalctl -u greenhouse-edge -o json -n 50              # journald records; MESSAGE holds the pino line
journalctl -u greenhouse-edge -o json | grep -F '"level":50' | tail     # errors (pino level 50 = error)
journalctl -u greenhouse-edge -f                         # follow
journalctl -u greenhouse-edge --since "1 hour ago"
journalctl --disk-usage                                  # should stay under 200M
```

pino levels: 10 trace, 20 debug, 30 info, 40 warn, 50 error, 60 fatal. Change verbosity with
`LOG_LEVEL` in `/etc/greenhouse/edge.env`, then restart. The shutdown path logs
`pump OFF settled at shutdown`. Grep for it after a restart.

### 5.3 Restart, stop, and pump state

```sh
sudo systemctl restart greenhouse-edge     # SIGTERM: pump OFF (<= 20 s), then start
sudo systemctl stop greenhouse-edge        # same OFF on the way down
```

After a restart the pump is UNKNOWN until the controller queries it. Confirm with
the dashboard. The pump state should move to `off`.

### 5.4 Backup and restore

Stop the edge and wait for a clean shutdown before copying the database. This example uses the
default `DB_PATH`; use your configured path if different. The backup contains account password hashes
and application data, so keep it private.

```sh
sudo systemctl stop greenhouse-edge
sudo install -m 0600 -o root -g root /var/lib/greenhouse-edge/greenhouse.sqlite /var/backups/greenhouse.sqlite
sudo systemctl start greenhouse-edge
```

Copy the backup off the Pi securely. To restore, stop the edge, replace the database with the backup,
restore ownership, then restart:

```sh
sudo systemctl stop greenhouse-edge
sudo install -m 0600 -o greenhouse -g greenhouse /var/backups/greenhouse.sqlite /var/lib/greenhouse-edge/greenhouse.sqlite
sudo systemctl start greenhouse-edge
```

`install.sh` does not back up; schedule backups yourself.

### 5.5 Retention

- `RETENTION_DAYS` (env, default 90) seeds the DB setting `retention_days`. Change it at runtime
  through `PUT /api/settings`. The DB value wins.
- Every six hours the retention job deletes expired readings, sensor messages and their metric rows. Irrigation sessions and commands are preserved. Set retention to zero to disable it.
- A full report creates one summary, one message and four metric rows. Monitor the SQLite file and WAL size when changing measurement frequency.

### 5.6 Account recovery

On the Pi, use the root console to create the first administrator or reset a user's password:

```sh
sudo sh -c 'set -a; . /etc/greenhouse/edge.env; cd /opt/greenhouse/edge; runuser -u greenhouse --preserve-environment -- node dist/infrastructure/database/manage-users.js bootstrap'
sudo sh -c 'set -a; . /etc/greenhouse/edge.env; cd /opt/greenhouse/edge; runuser -u greenhouse --preserve-environment -- node dist/infrastructure/database/manage-users.js reset'
```

The CLI prompts for username and password; passwords are not echoed or passed in arguments.
Bootstrap succeeds only when no active admin exists. Reset passwords are temporary and must be
changed at the next sign-in. Administrators can manage viewer, operator, and admin accounts in
the dashboard.

### 5.7 Upgrade and rollback

```sh
cd ~/smart-greenhouse && git pull
sudo ./deploy/install.sh               # re-applies everything; keeps the same secrets
```

The installer stops the service (pump OFF) before it swaps files, runs pending migrations, then
restarts and checks `/healthz`. The pump is off while the service is down, so avoid upgrading during
a watering run. `/etc/greenhouse/edge.env` is kept across upgrades, and a new setting missing from it
uses its default. Migrations are forward-only. To roll back the code, check out the
old commit and re-run the installer. To roll back the schema, restore the pre-upgrade backup (section
5.4). Take a backup before any upgrade that includes a new migration.

### 5.8 Common failures

| Symptom | Likely cause | Action |
|---|---|---|
| `invalid configuration` in the log | a bad or missing env key | the log lists every bad key; fix `/etc/greenhouse/edge.env` |
| `schema not confirmed at boot` | DB down or migration failed | `journalctl` for the migration error; the migrator retries every 10 s |
| `db: false`, starts refused | DB unreachable | check SQLite path, disk space and permissions; the edge resumes on its own |
| pump `unknown` for long | actuator unreachable or unconfirmed OFF | check the actuator; the OFF is re-sent with backoff up to 60 s |
| commands `failed` `refused: sensor stale` | no reading within `stale_timeout_s` | check sensor power and Thread route |
| `409 daily_cap_reached` on a manual start | daily budget used, or DB down (see limitations) | check `daily_runtime_s` in `/api/status` |
| dashboard requests sign-in | session expired or account disabled | sign in again or ask an administrator |

---

## 6. Calibration

Soil readings are raw ADC counts, 0..4095. Wetter soil reads LOWER. Two points set the scale:
`soil_dry_raw` (in air) and `soil_wet_raw` (in water). `soil_pct` is linear between them, clamped
to 0..100. The defaults (3000 dry, 1200 wet) are placeholders and must be replaced.

Procedure:

1. Open `/classic/#calibrate` and confirm the raw soil value updates live.
2. **Dry point.** Hold the probe in free air at room temperature, dry, for about 30 s until the
   raw value is stable. Press the **DRY** capture button. The reading must be less than 60 s old. Otherwise the
   API returns `409 no_recent_reading`.
3. **Wet point.** Put the probe in tap water up to the sensor's marked line (never past the
   electronics). Wait about 30 s until stable. Press the **WET** capture button.
4. Check the result. The probe in air should show `soil_pct` near 0, and in water near 100. Check
   the saved values in the dashboard.
5. Put the probe in its final position in the bed and confirm `soil_pct` is plausible.

Errors: `409 dry_equals_wet` if the two captures give the same raw value (repeat with a clearer
difference). `409 no_recent_reading` if the last reading is over 60 s old.

Calibration changes the normalisation for future readings only. Past readings keep the `soil_pct`
they were stored with. Calibrate again after any probe swap or replacement.

---

## 7. Safety model

The pump can flood or dry out a bed. The edge decides when to irrigate and
the [actuator firmware](../firmware/actuator/README.md) independently applies
command expiry, duplicate handling, and a local runtime limit.

### 7.1 Edge-side limits

Defaults from `SETTINGS_DEFAULTS` (`edge/src/types.ts`). Runtime values live in the DB `settings`
table and can be changed through `PUT /api/settings` within the API's validation ranges.

| Rule | Where | Default | Behaviour |
|---|---|---|---|
| Max run | `modules/irrigation/rules/decide.ts` (start clamp, stop) | `max_run_s` 60 (1..600) | a start is clamped to this; a running pump stops when it elapses |
| Daily budget | rules + controller | `daily_max_s` 600 | runtime on the server's LOCAL day, counted from DB events; no start when used up; a run that hits the cap stops |
| Min interval | rules | `min_interval_s` 1800 | a start is refused until this long after the last run ended; applies to manual starts too |
| Low / high thresholds | rules | `low_threshold` 30, `high_threshold` 60 | auto starts only below low; a running pump stops at or above high |
| Auto on/off | rules | `auto_enabled` true | global switch for automatic starts; manual still works |
| Stale sensor | rules | `stale_timeout_s` 900 (60..86400) | no start (auto or manual) without a reading in this window; alarm `sensor_stale`. A running pump is **not** stopped by staleness: it is bounded by max run and the actuator timer |
| Implausible jump | `modules/irrigation/rules/assess.ts` | `max_soil_jump_pct` 40 | a soil change over 40 points is ignored (alarm `soil_jump_ignored`). Three agreeing readings over a minimum span re-baseline the filter |
| Raw range | CoAP validation | `t` −40..85, `rh` 0..100, `light`/`soil` 0..4095 | out-of-range or malformed payloads get `4.00` and are not stored |
| Unknown pump | controller + rules | — | never starts from unknown. Queries first. An unconfirmed OFF stays "unknown" and is re-sent with backoff 5 s to 60 s |
| Command expiry | `modules/irrigation/services/command-manager.ts` | `command_expiry_s` 30 (5..300) | each command carries `exp`; it is not sent after expiry and ends `expired` |
| Retries | `modules/irrigation/services/command-manager.ts` | `command_max_retries` 3 (1..5) | at most N sends, backoff 500 ms, 1 s, 2 s, capped at 4 s, never after expiry |
| Manual OFF | rules (priority 1) | always | honoured before anything else; coalesced if one is already in flight |
| Manual ON | API + rules | `duration_s` 1..`max_run_s` | non-numeric `400`; a number is clamped to 1..`max_run_s`, then to the remaining daily budget |
| Restart recovery | controller boot | — | pump starts UNKNOWN. A safe OFF is sent if an open event, a pump-on record, or an unreadable DB state is found. Open events are closed as `aborted` |
| Shutdown | `main.ts` | 20 s hard limit | no new starts; pump OFF sent (1.5 s send, 3 s wait for confirmation); pool closed |
| DB down | buffered repo + controller | SQLite availability | new starts refused (`db_unavailable`); readings buffered in RAM; pump OFF path does not depend on the DB |

Shutdown and DB-down details:

- **Pump OFF does not wait on the database.** An OFF without an `id` (shutdown, recovery, plain
  manual OFF) is sent first and persisted in the background. An OFF that carries an `id` does a
  duplicate lookup in the DB before it is sent, so prefer omitting `id` for emergency OFF.
- **New starts are refused while the DB is down.** Each DB call has a deadline, so a hung DB
  cannot stall the rules loop.
- **Known oddity:** the API reports this refusal as `409 daily_cap_reached`, because the public
  error list does not include a DB code. Check `/api/status` `db` to tell them apart.

### 7.2 Actuator-side limits

| Rule | Requirement |
|---|---|
| Hard max run | `max_s` starts a local timer. The pump turns OFF when it elapses, with or without network |
| Expiry | a command whose `exp` is in the past gets `4.08`, and nothing happens |
| Idempotency | stored command IDs replay their previous reply across reset. Expired records can be reclaimed |
| Boot state | OFF |
| Fail-off hardware | recommended: a relay or driver that de-energises the pump on watchdog or power loss |

The edge and the actuator fail independently. If the edge dies mid-run, the actuator's `max_s`
timer is the stop. That is why `max_s` must be a local timer and not a request the edge has to
repeat.

### 7.3 What the system will not do

- Start on unknown pump state.
- Start on stale or missing sensor data.
- Start while the DB is down.
- Start past the daily budget or the min interval.
- Run longer than `max_run_s` per run, or past the high threshold.
- Send a command after its expiry.
- Accept a soil value that jumped more than the filter allows without re-confirmation.

---

## 8. Swapping the actuator adapter

Only `edge/src/integrations/actuator/adapter.ts` knows the wire format. The rest of the edge speaks the
`Actuator` interface from `edge/src/types.ts`. To replace the CoAP driver (different protocol, a
GPIO relay, an MQTT bridge):

1. Implement `ActuatorAdapter` in a new file, or edit `adapter.ts`, keeping the exported
   `createCoapActuatorAdapter` signature.
2. Keep the semantics of `ActuatorAdapter` (`edge/src/types.ts`): `send(cmd)` resolves with an
   `ActuatorAck` or rejects, and `query()` returns the current pump state. Sends must be idempotent
   per command `id` and must honour `exp` and `ACTUATOR_TIMEOUT_MS`. A timeout is a failure, not a
   success. The errors in `adapter.ts` (`ActuatorTimeoutError`, `ActuatorRejectedError`, and so on)
   are how the command layer tells the cases apart.
3. Wire it in `main.ts` where `createCoapActuatorAdapter` is called. Nothing else changes.
4. Run `pnpm test` in `edge/`. The actuator suite (`actuator/adapter.test.ts`,
   `commands.test.ts`) runs against the contract.
5. Bench test with `pnpm mock-actuator` first. Then test an adverse run: `MOCK_NEVER_ACK=1` (the
   edge must retry idempotently) and `MOCK_DROP_RATE=0.5`.
6. Before the first real run, verify the limits in section 7.2 using the
   [actuator bench checks](../firmware/actuator/README.md#bench-check).

The edge does not care what the actuator is, only that it answers with the contract.

---

## 9. Known limitations and assumptions

- **Soil sensor direction.** Raw soil values fall as the soil gets wetter. The normalisation
  assumes this.
- **Placeholder calibration.** `SOIL_DRY_RAW` 3000 and `SOIL_WET_RAW` 1200 are placeholders until
  calibrated (section 6).
- **Node identity fallback.** A node's id is the `id` field in its payload if present. Otherwise it
  is the CoAP source address, which changes if the node's Thread address changes.
- **No CoAP authentication or DTLS on sensor ingest.** Anyone on the Thread network can post a
  reading. The mitigation is Thread network security (commissioning credentials). Do not expose
  `COAP_PORT` to anything else.
- **Offline backlog.** Cloud sync retains unacknowledged alarms and watering events. Monitor free disk space if the receiving server is unreachable for long periods.
- **API error mapping.** A DB-down start refusal is reported as `409 daily_cap_reached` (section 7.1).
- **Actuator CoAP has no application-level authentication.** Restrict network access to trusted hosts.
- **Single pump.** Per-node display and history are independent. Automatic control still uses the shared controller and its latest accepted sample.
- **ACTUATOR_HOST defaults to loopback.** Nothing listens there in production unless the mock is
  enabled. Set it explicitly when the driver is installed.
- **Time-zone dependence.** The daily budget uses the OS zone, and a wrong zone moves the reset
  (section 4.2).
- **Board-level watchdog.** The Pi itself has no watchdog configured by this repo. A hung Pi needs
  a hardware or systemd watchdog. Not in scope here.

---

## 10. Architecture decision records

| ADR | Decision |
|---|---|
| [001](adr/001-sse-over-websocket.md) | Server-Sent Events over WebSocket for live updates |
| [002](adr/002-pg-without-orm.md) | PostgreSQL with hand-written SQL, no ORM |
| [003](adr/003-pure-rules-engine.md) | Rules engine as a pure function |
| [004](adr/004-outbox.md) | Transactional outbox for future cloud sync |
| [005](adr/005-edge-side-safety-limits.md) | Safety limits enforced on the edge |
| [006](adr/006-actuator-side-safety-limits.md) | Independent safety limits on the actuator |

Contracts: `docs/API.md`. Env reference: `edge/.env.example`. Sensor simulator: `sim/README.md`.
