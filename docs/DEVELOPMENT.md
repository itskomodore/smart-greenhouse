# Development guide

For engineers working on the edge service, dashboard or simulator. Read the [root README](../README.md) first for what the system does; this guide covers how the code is organised and how to change it safely. Deployment and ops are in [README.md](README.md); the HTTP/CoAP contract is in [API.md](API.md).

## 1. Setup

Use Node 22.13+, npm and pnpm.

```bash
npm --prefix frontend ci
cd edge && pnpm install --frozen-lockfile
cp .env.example .env          # optional local settings
pnpm dev                      # builds dashboard, then starts CoAP :5683 and HTTP :8080
```

SQLite defaults to `./greenhouse.sqlite` relative to the edge working directory. Set `DB_PATH` to override it. For a one-time legacy import, set `DATABASE_URL` and `DB_PATH` and run `pnpm -C edge import:postgres`; the target must not exist. PostgreSQL is needed only for import.

| Task | Command |
|---|---|
| Typecheck | `cd edge && pnpm typecheck` |
| All edge tests | `cd edge && pnpm test` |
| One file or pattern | `pnpm exec vitest run test/scenarios/s3` |
| Build | `cd edge && pnpm build` packages the server, both UIs and SQLite migrations under `dist/` |
| Mock actuator | `cd edge && pnpm mock-actuator` |
| Dashboard | Open Sprout at `http://localhost:8080/` or classic at `http://localhost:8080/classic/`. Run `cd edge && pnpm build:dashboard` to rebuild both while Edge runs. |
| Checks | `cd edge && pnpm typecheck && pnpm test` (covers edge and dashboard) |
| Sensor simulator | `cd sim && pnpm tsx sensor-sim.ts --mode drying --interval 5` |

## 2. Repository map

```
edge/src/
  main.ts                     boot and wiring
  types.ts, config/           shared contracts and environment
  modules/sensors/            CoAP ingest, validation, normalization, reading API
  modules/irrigation/         controller, pure rules, command lifecycle, pump API
  modules/accounts/           account/session API and persistence
  modules/settings/           settings and calibration API
  modules/weather/            forecasts, advice, archive and advice API
  integrations/actuator/      CoAP pump adapter and mock actuator
  integrations/cloud/         optional HTTP gateway and outbox delivery
cloud/                        independent monitor, ingest API and SQLite database
  infrastructure/             SQLite, HTTP server/SSE, shared CoAP, clock, bus and logging
edge/test/                    unit/, integration/, scenarios/, contract/, support/, harness/
frontend/src/                 Sprout frontend at /
edge/dashboard/src/           classic dashboard at /classic/
sim/                          sensor simulator
deploy/                       systemd units and installer
```

Backend tests live under `edge/test/`. Classic dashboard tests remain with the dashboard.

Sprout uses `frontend/package-lock.json`. Run `npm --prefix frontend ci` after changing that lockfile. For live editing run `npm --prefix frontend run dev` alongside Edge. Vite proxies `/api` to the local service. The Edge build always uses same-origin `/api` even if `VITE_API_URL` is set for standalone development.

`pnpm build:dashboard` from `edge/` builds Sprout first into `dist/dashboard/` and then classic into `dist/dashboard/classic/`. The first build empties the output directory. Keep this order and use the combined command for rebuilds. Use `pnpm build` followed by `pnpm start` to test the complete deployment locally.

## 3. Data flow

```
sensor ──CoAP POST /sensor──▶ sensors/routes/coap ── validate ─▶ normalize ─▶ BufferedRepo.insertReading ─▶ SQLite
                                   │                                         │
                                   └──────── bus 'reading' ───────┬──────────┘
                                                                  ▼
                              irrigation-service  (tick every RULES_TICK_MS)
                                  │  assessReading (jump filter)   decide(RulesState) ─▶ Decision
                                  ▼
                              CommandManager ──adapter.ts──CoAP PUT /pump──▶ actuator
                                  │ persist, retry, expiry, ack
                                  ▼
                           bus 'pump' / 'event' / 'alarms' ──▶ infrastructure/http/sse ──▶ dashboard
```

- **Bus topics** (`src/infrastructure/event-bus.ts`): `reading`, `pump`, `event`, `alarms`, `settings`, `db`. The `alarms` topic always carries the **full** active set, not a delta. Anything that publishes alarms must merge in `BufferedRepo.activeAlarms()` or `db_down` is lost.
- **Time** is injected (`Clock` in `infrastructure/clock.ts`, `RulesState.now`). Never call `Date.now()` in `rules/`.
- **IDs and idempotency:** every command has a uuid. Submitting the same id twice returns the existing command and sends nothing.

## 4. Module responsibilities

| Module | Owns | Does not do |
|---|---|---|
| `modules/sensors/validation/sensor-payload.validation.ts` | Strict payload checks (types, ranges, size ≤ 256 B). Error text never echoes input. | Normalization. |
| `modules/sensors/services/normalization.ts` | `soil_pct`, `light_pct`, node id, server timestamp. Throws `CalibrationError` when dry equals wet. | Storage. |
| `modules/irrigation/rules/decide.ts` | `decide(state) → Decision`. All start/stop/query logic. | I/O, clocks, logging. |
| `modules/irrigation/rules/assess.ts` | Jump filter: `assessReading(prev, next, settings)`. | State. |
| `integrations/actuator/adapter.ts` | **The only file with actuator paths and payload shapes.** | Retry logic. |
| `modules/irrigation/services/command-manager.ts` | Persist-before-send, retries (`command_max_retries` total sends), expiry, idempotency, `pump_failed` latch. | Deciding when to irrigate. |
| `modules/irrigation/services/irrigation.service.ts` | Tick, builds `RulesState`, executes `Decision`, irrigation events, daily accounting, restart recovery, max-runtime guard. | Rule logic (calls `decide`). |
| `infrastructure/database/buffered-repo.ts` | Wraps the SQLite repo. Bounded in-memory ring while DB is down, ordered flush, cached settings and alarms. | SQL. |
| `infrastructure/http/app.ts` | Registers module routes, auth, SSE and the static dashboard. | Controller internals (uses ports in `infrastructure/ports.ts`). |

## 5. Safety design (read before changing the controller)

Irrigation is the only action with real-world consequences. These invariants are enforced by code and tests; a change that weakens one needs a matching ADR (see [adr/005](adr/005-edge-side-safety-limits.md) and [adr/006](adr/006-actuator-side-safety-limits.md)).

1. **Never start when the pump state is unknown.** After boot or any failed command the state is `unknown`; the controller queries or turns the pump off first.
2. **Every ON carries `max_s`** (min of requested, `max_run_s`, remaining daily budget) and the edge also stops the run itself. The actuator's timer is a backstop, not the only limit.
3. **Commands expire.** A command is never sent at or after `expires_at`, including during retry backoff and after a restart. An ON that timed out and then expired is treated as possibly applied: pump `unknown`, safe OFF.
4. **Retries are bounded** (default 3 total sends), then the command is `failed` and `pump_failed`/`actuator_unreachable` is raised. `pump_failed` latches until a successful ON ack (or 15 min plus a later ack).
5. **OFF never depends on the DB.** The guard and manual OFF run before any DB read in a tick, OFF persistence is detached, and settings come from a cache. New starts are refused while the DB is down.
6. **A stop beats an in-progress start.** `requestOff` bumps a stop epoch; every start re-checks it after each `await` and never dispatches if it changed.
7. **Stale sensor blocks starts.** It does not stop a running pump; the run is bounded by `max_run_s`.
8. **Restart recovery:** pump set to `unknown`, any open irrigation event is closed `aborted` after an OFF, and `min_interval` is restored from the last event end.
9. **Daily cap** is counted in memory as well as from the DB so a DB outage cannot hide runtime.

Known open issues (from the final audit, not yet fixed; resolve before connecting a real pump):

- **F3:** OFF can be sent while an ON PUT is still retrying; UDP reordering could land the ON after it. The actuator's `max_s` timer is the backstop.
- **F5:** run charge and max-run stop are timed from the ack, not from the send.
- **F6:** the guard and charge use the wall clock; a backward NTP step could delay a forced OFF. A monotonic clock is needed.
- **F7:** `BufferedRepo` has no `isDown()`, so the controller's DB-health gate is dead code. DB-down protection currently works because a query throws.

## 6. Testing

- **Unit tests** live in `edge/test/unit/` (`*.test.ts`). `rules/` has table-driven, boundary and 20k-case property tests.
- **Database tests** use temporary SQLite files or in-memory databases. Set `DATABASE_URL_TEST` to a disposable PostgreSQL database to exercise the optional legacy-import test.
- **Scenario tests** in `edge/test/scenarios/` wire the real CoAP server, validator, rules, controller and command manager against a fake clock, `FakeActuator` and `MemRepo` (`edge/test/support/actuator/test-support.ts`). One file per adverse scenario: malformed payloads (S1), stale sensor (S2), actuator never acks (S3), expired command (S4), max runtime and daily cap (S5), restart mid-irrigation (S6), duplicate id (S7), DB outage (S8), soil jump (S9), OFF during start (S10), DB down after a run (S11).
- **Rig:** `edge/test/harness/rig.ts` builds the whole stack. New scenarios should use it, advance time with `FakeClock`, and avoid real sleeps.
- **Fault injection:** `MemRepo` supports throw and hang modes per call; `FakeActuator` scripts replies, delays and drops.
- When you fix a safety bug, add a scenario that fails first.

## 7. Common changes

**Add or change a setting.** Add the field and default in `types.ts` (`Settings`, `SETTINGS_DEFAULTS`); add range validation in `modules/settings/validation/settings.validation.ts` and the matching client check in `edge/dashboard/src/lib/format.ts`; show it in `SettingsForm.tsx`; document it in `API.md`.

**Add an environment variable.** Add it to `config/schema.ts` (or `config/index.ts` for non-contract keys), then to `edge/.env.example`. Every key must appear in `.env.example`:

```bash
cd edge && for k in $(grep -hoE "^ +[A-Z][A-Z0-9_]+: " src/config/schema.ts src/config/index.ts | tr -d " :" | sort -u); do grep -qE "^#? ?$k=" .env.example || echo MISSING $k; done
```

**Add a migration.** Add `edge/src/infrastructure/database/sqlite-migrations/00N_name.sql` (plain SQL, applied in order inside a transaction, recorded in `schema_migrations`). Never edit an applied migration. If you add a `Repo` method, implement it in `SqliteRepo` and `BufferedRepo` and `MemRepo` (`edge/test/support/actuator/test-support.ts`).

**Add an API endpoint.** Add the route under the relevant `modules/*/routes/` and register it in `infrastructure/http/app.ts`, a Zod schema in the relevant module validation file, and a test with `fastify.inject`. Apply the required session role and check the origin on writes. Return errors as `{error, message}`. Update `API.md` and `edge/dashboard/src/types.ts`.

**Change the actuator protocol.** Edit `integrations/actuator/adapter.ts` only; update the mock in `integrations/actuator/mock-actuator.ts` and the actuator section of `API.md`. Nothing else should know the path or payload.

**Change rules.** Edit `modules/irrigation/rules/decide.ts`, add table cases including the exact boundary, and keep the property test green. Do not add I/O or clock reads.

## 8. Conventions

- TypeScript strict, ESM with NodeNext: import with `.js` extensions.
- Log with pino (`createLogger('name')`), JSON, never `console.log`. Do not log tokens or the database URL.
- Every background promise needs a `.catch`; every timer needs a clear path and should be `unref`'d if it must not block exit.
- Anything per-node or per-id that grows with untrusted input must be bounded (LRU or ring).
- Dashboard: no external fonts, scripts or CDNs (it must work offline); render server text as text, never as HTML; keep the JS bundle under about 120 KB gzipped (currently about 83 KB).
- Public contracts (`types.ts`, `config/schema.ts`, `001_init.sql`, `API.md`) change deliberately: update the code on both sides in the same change.

## 9. Rain-aware irrigation

Weather advice defaults to `disabled`. For a site where rain reaches the controlled soil, set `WEATHER_LATITUDE` and `WEATHER_LONGITUDE` on the Pi and start with `WEATHER_MODE=observe`. The dashboard shows the proposed deferral while the controller uses threshold rules. Test with the simulator and mock actuator before switching to `enabled`. Return to `observe` or `disabled` and restart the edge service to stop applying rain deferrals.

The Pi fetches hourly forecasts every 30 minutes and treats them as stale after 90 minutes. An eligible automatic start can wait for the next full forecast hour if it predicts at least 1 mm of rain with at least 70% probability. Three accepted moisture readings from the same sensor must span at least 15 minutes in the last 30 minutes. The projected soil moisture must stay above the low threshold minus five percentage points, with a floor of zero. A deferral ends at the original deadline, on critical moisture, or when forecast support or start eligibility disappears.

The archive keeps forecasts and advice transitions for 90 days. Compare observe-mode recommendations with actual moisture, then bench-test command expiry, duplicate commands, delayed ON after OFF, the actuator runtime limit, and Pi restarts before enabling with a real pump. Water use remains pump runtime until volume can be measured.

## 10. Debugging

```bash
curl localhost:8080/healthz
curl localhost:8080/api/status | jq
journalctl -u greenhouse-edge -o json -f | jq -r '[.PRIORITY,.MESSAGE]|@tsv'     # on the Pi
LOG_LEVEL=debug pnpm dev
MOCK_NEVER_ACK=1 pnpm mock-actuator                                                # actuator that never replies
pnpm tsx sensor-sim.ts --mode garbage --count 20                                   # expect 4.00 / 4.15 on every message
```

| Symptom | Likely cause |
|---|---|
| "Database unreachable; readings are buffered in memory" | Check SQLite path, disk space and directory permissions. Readings flush in order once it recovers. |
| Dashboard shows "stale" | No reading within `stale_timeout_s`; check the simulator or sensor target. |
| Pump never starts | Pump state `unknown` (actuator unreachable), sensor stale, inside `min_interval_s`, daily cap hit, or DB down. The decision reason is logged. |
| Sensor target shows "interface not found" | No `wpan0` on this machine; set `THREAD_IFACE` or run the OTBR. |
| `401 unauthorized` | Sign in again if the session expired or was revoked. |
| `503 auth_unavailable` | Check SQLite path, permissions and migrations. |
