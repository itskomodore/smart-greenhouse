# Smart Greenhouse

Offline-first IoT greenhouse monitor and auto-irrigation (course IT4735E).

A battery-powered ESP32-C6 sensor node reports over Thread every 5 minutes. An **edge service** on a Raspberry Pi 4 stores the readings, serves a dashboard, and decides when to run the pump. An always-powered ESP32 actuator switches the pump on command. Monitoring and irrigation work with no Internet.

```
 ESP32-C6 sensor ──CoAP/Thread──▶ OTBR (Pi) ──▶ ┌─────────── edge (Node.js) ───────────┐
 {"t","rh","light","soil"}                      │ CoAP ingest → SQLite                 │
                                                │ rules engine → command manager ──────┼─CoAP─▶ ESP32 actuator ─▶ pump
 Browser (LAN) ◀── HTTPS + SSE ──────────────────┤ Fastify API + dashboard (static)     │
                                                └──────────────────────────────────────┘
```

## Repository layout

| Path | What |
|---|---|
| [edge/](edge/) | Edge service: CoAP ingest, SQLite, rules engine, actuator client, HTTP API |
| [frontend/](frontend/) | Sprout, the default Edge frontend at `/` |
| [cloud/](cloud/) | Optional multi-Edge monitor, API and independent SQLite database |
| [edge/dashboard/src/](edge/dashboard/src/) | Classic dashboard at `/classic/` for calibration, settings, users and live diagnostics |
| [sim/](sim/) | Sensor simulator (normal, drying, stuck, garbage) |
| [deploy/](deploy/) | systemd units, `install.sh` for Raspberry Pi OS, journald config |
| [contracts/](contracts/) | Shared sensor, actuator, and dashboard wire contracts |
| [docs/](docs/) | [README](docs/README.md) (full guide and runbook), [API.md](docs/API.md), [ADRs](docs/adr/) |
| [firmware/](firmware/) | Sensor and [pump actuator](firmware/actuator/README.md) firmware |

The Thread border router runs separately. Cloud forwarding is opt-in. All pump control stays on the Edge.

## Quick start (development)

Needs Node 22.13+, npm and pnpm. SQLite is built into Node.

```bash
# edge/.env
#   NODE_ENV=development
#   DB_PATH=./greenhouse.sqlite

npm --prefix frontend ci                      # install once and after frontend lockfile changes
cd edge && pnpm install && pnpm dev            # builds both UIs, starts CoAP :5683 and HTTP :8080
cd edge && pnpm mock-actuator                  # fake pump on :5684 (MOCK_NEVER_ACK=1 to test failures)
cd sim && pnpm install && pnpm tsx sensor-sim.ts --mode drying --interval 5
```

Open Sprout at `http://localhost:8080/` or the classic dashboard at `http://localhost:8080/classic/`. Both share the same Edge session and API. Use the classic dashboard for calibration, account management and controller settings. While Edge is running, use `cd edge && pnpm build:dashboard` to rebuild both UIs, then reload the page.

When ThingsBoard uses the default ports, set the following in the local `edge/.env`. Open `http://localhost:18080` instead. The simulator, mock actuator and frontend development proxy read these settings. The Pi installer uses its own environment.

```dotenv
NODE_ENV=development
HTTP_PORT=18080
PUBLIC_ORIGIN=http://localhost:18080
COAP_HOST=127.0.0.1
COAP_PORT=15683
ACTUATOR_PORT=15684
```

For a physical sensor, configure the [ESP32 sensor](firmware/sensor/README.md) with the Pi's Thread address and port. After upgrading from firmware that inverted the soil count, capture fresh dry and wet calibration points with automatic irrigation disabled.

Create the first administrator with `pnpm -C edge exec tsx src/infrastructure/database/manage-users.ts bootstrap`, then sign in. The command uses the same `DB_PATH` as Edge, with shell settings taking precedence over `edge/.env`.

## Local Cloud monitor

Use Node 22.13+ and open two terminals in the repository root. Stop any previous local Edge process first. The monitoring service is independent of ThingsBoard.

```sh
cd cloud
npm ci
npm run setup
npm start
```

Open `http://127.0.0.1:19090/` and paste the value of `CLOUD_VIEWER_KEY` from `cloud/.env`. Setup creates private local configuration in `cloud/.env` and `edge/.env.cloud` only if neither exists. Never commit these files. In the second terminal, install and start Edge with forwarding enabled.

```sh
npm --prefix frontend ci
cd edge
corepack pnpm install --frozen-lockfile
corepack pnpm build
npm run start:cloud
```

Use the normal Edge development configuration in `edge/.env` for the HTTP origin, CoAP ports and DB path. The cloud overlay overrides only the forwarding settings. Use `npm start` from `edge/` to run with the normal configuration. The local Cloud file is `cloud/data/cloud.sqlite`. A heartbeat appears on startup and every 15 seconds. Only new measurements, irrigation sessions and alarm transitions created with sync enabled are queued. The Cloud page refreshes every 15 seconds.

For a separate host, set `NODE_ENV=production` for Cloud, keep the HTTP listener on loopback and terminate HTTPS at a reverse proxy. Set a random viewer key and set `CLOUD_EDGE_KEYS` to a JSON object mapping each Edge ID to its own random token. Use at least 32 URL-safe characters for each secret. The viewer can see all configured sites with data. Configure `CLOUD_ENABLED=true`, `CLOUD_URL` (HTTPS origin without a trailing slash), `CLOUD_EDGE_ID` and the matching `CLOUD_TOKEN` in the Pi's `/etc/greenhouse/edge.env`. Restart the services after rotating credentials. Back up the Cloud database independently.

## Tests

```bash
cd edge && pnpm typecheck && pnpm test          # covers edge and dashboard
cd cloud && npm test                            # run from the repository root in a separate shell
cd cloud && npm run test:sync                   # after building Edge, from the repository root
```

The scenarios in `edge/test/scenarios/` cover: malformed or out-of-range payloads, sensor silent past the stale timeout, actuator that never acknowledges, command expired before delivery, max runtime and daily cap, restart mid-irrigation, duplicate command id, DB outage, implausible soil jumps, and a manual OFF during an in-progress start.

## Deploy to a Raspberry Pi

```bash
sudo ./deploy/install.sh --http-host <pi-lan-ip> --actuator-host <actuator-ip>
```

Installs Node, pnpm and Caddy, creates the SQLite database, builds and stages the app under `/opt/greenhouse`, and starts the edge and HTTPS services. Trust the local CA and create an administrator as described in the deployment guide. It is safe to re-run to upgrade. The firewall and timezone are not changed; the script prints examples. Details, runbook, backup and rollback are in [docs/README.md](docs/README.md).

### Update a deployed Pi

After you commit and push from your dev machine:

```bash
# on the Pi
cd ~/smart-greenhouse && git pull
sudo ./deploy/install.sh        # no flags needed; keeps the same secrets and settings
```

The installer installs frontend and Edge dependencies and builds both UIs before stopping the service. It then swaps files, runs pending migrations, restarts Edge and checks `/healthz`. With the default `DASHBOARD_DIR=/opt/greenhouse/edge/dist/dashboard`, it also verifies Sprout at `https://<pi-lan-ip>/` and the classic dashboard at `https://<pi-lan-ip>/classic/`. A custom `DASHBOARD_DIR` is preserved. The pump is off while the service is down, so avoid upgrading during a watering run.

- Back up before an upgrade that adds a migration (see [backup instructions](docs/README.md#54-backup-and-restore)). Migrations only go forward.
- Edits to `/etc/greenhouse/edge.env` survive upgrades. A new setting you have not added to that file uses its default.
- Roll back with `git checkout <old-commit>` and re-run the installer. If the older release built the dashboard separately, restore its installer default `DASHBOARD_DIR=/opt/greenhouse/dashboard/dist` before running the older installer. Restore the backup to roll back the schema too.
- Never commit `edge/.env`; it may hold legacy database credentials (it is git-ignored, but check `git status`).

## How it behaves

- **Input:** sensor sends CoAP `POST` or `PUT` to `/sensor` with `{"t":23.41,"rh":55.2,"light":812,"soil":1530}`. Invalid payloads get `4.00` and never crash the server. The server timestamps each reading.
- **Normalization:** `soil_pct` is computed from raw ADC using dry/wet calibration (set on the dashboard); `light_pct = light / 4095 * 100`. Raw values are stored too.
- **Auto irrigation:** start below the low threshold (default 30 %), stop at the high threshold (60 %) or the max runtime, with hysteresis and a minimum interval between runs.
- **Safety limits**, enforced on the edge and sent to the actuator as a runtime limit:
  - max runtime per run and a daily total;
  - commands expire (default 30 s) and need an acknowledgement, with at most 3 attempts;
  - no auto start when the sensor has been silent for 15 minutes, and an alarm is raised;
  - no start when the pump state is unknown, for example after a restart (the edge queries or turns the pump off first);
  - implausible soil jumps are ignored and logged;
  - the pump-off path does not depend on the database.
- **Dashboard:** live cards, 1 h / 24 h / 7 d charts, pump panel with ON (duration) and OFF, last 10 irrigation events, settings, calibration, and an alarm banner. Dark mode and mobile-friendly.
- **API:** Fastify with Server-Sent Events. Sign-in uses individual accounts and session cookies. Edge listens on loopback behind Caddy HTTPS for LAN access. See [docs/API.md](docs/API.md).

## Assumptions and known limitations

- The capacitive soil sensor reads **lower when wetter**. The default calibration (dry 3000, wet 1200) is a placeholder; calibrate on the dashboard.
- [ESP32-C6 actuator firmware](firmware/actuator/README.md) implements `GET /pump` and `PUT /pump` on Thread. The edge wire contract lives in [edge/src/integrations/actuator/adapter.ts](edge/src/integrations/actuator/adapter.ts).
- A sensor without an `id` field is identified by its CoAP source address.
- Sensor ingest has no CoAP-level authentication; it relies on Thread network security.
- The daily cap uses the Pi's local day, so set the timezone on purpose.
- Garden plants can be linked to individual sensors. The pump and its automatic rules are shared. There are no independent per-plant valves.
- Cloud keeps its own history. Monitor disk usage. Edge drops delivered queue entries after one day and unsent measurement copies after 30 days of backlog. Local sensor history follows its own retention setting.
- Known open controller issues (OFF sent while an ON is still retrying, run timed from ack not send, wall-clock based guard) are tracked in the project notes. Resolve them before wiring a real pump.
- Not yet run on real hardware: the systemd units, `install.sh`, the real actuator, and the dashboard in a real browser.

## Further reading

[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for the developer guide (code map, data flow, safety invariants, testing, how to make common changes); [docs/README.md](docs/README.md) for the architecture, ops runbook, calibration procedure and safety model; [docs/API.md](docs/API.md) for the HTTP and CoAP contract; [docs/adr/](docs/adr/) for design decisions.
