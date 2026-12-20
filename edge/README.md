# Edge service

The edge is one Node.js process running locally on the Raspberry Pi. It receives sensor reports, stores readings, controls irrigation, and serves the dashboard.

## Data flow

Sensor firmware → `src/modules/sensors/routes/sensor-coap.routes.ts` → sensor validation and normalization → shared SQLite storage → dashboard HTTP and SSE.

The event bus also sends readings to `src/modules/irrigation/`, whose rules and controller issue commands through `src/integrations/actuator/`. HTTP endpoints live in each module's `routes/`; shared HTTP, database, CoAP transport, clock, event bus and logging are in `src/infrastructure/`; process shutdown lives in `src/lifecycle/`. `src/integrations/cloud/` sends queued events to the optional [Cloud monitor](../README.md#local-cloud-monitor). `src/main.ts` wires these components together.

Each module keeps HTTP or CoAP route registration in `routes/` and request handlers in `controllers/`. Domain services and specialized repositories live under `services/` and `repositories/` when needed; the SQLite repository and other shared components stay in `infrastructure/`. Irrigation rules remain pure in `modules/irrigation/rules/`.

`src/contracts/` contains Zod schemas and TypeScript contracts shared by the edge and dashboard. The edge validates API requests, response payloads, sensor payloads and actuator replies; the dashboard validates request bodies, response payloads and SSE events. Shared telemetry and account types are derived from Zod. Firmware is written in C and does not import these TypeScript contracts; cross-device behavior is documented in the repository-root `contracts/`.

Sprout (`../frontend`) is served at `/` and the classic dashboard (`dashboard/`) at `/classic/`. Both use the same `/api` and session cookie. On a deployed Pi, Caddy terminates HTTPS and proxies to the loopback HTTP listener. Firmware uses CoAP/UDP over Thread. The shared wire contracts are in [contracts/](../contracts/README.md).

## Development

Use Node 22.13+, npm and pnpm. Run these commands from `edge/`.

```sh
npm --prefix ../frontend ci
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm dev
```

`pnpm build` packages the server, migrations and both browser builds in `dist/`. Use `pnpm start` to serve that build or `pnpm build:dashboard` to rebuild just the browser assets.

Create the initial admin as described in the [root README](../README.md). Use `pnpm mock-actuator` to exercise pump commands without hardware. `../sim/` supplies a simulated sensor. See the [development guide](../docs/DEVELOPMENT.md) for environment settings, troubleshooting, and safety invariants.

Backend tests are grouped in `test/unit/`, `test/integration/`, `test/scenarios/`, `test/contract/`, and `test/support/`. Dashboard tests remain alongside dashboard code.

## Safety

The controller has documented unresolved safety issues. Read the [safety design](../docs/DEVELOPMENT.md#5-safety-design-read-before-changing-the-controller) before changing control behavior or connecting a real pump.
# Plant profile and AI suggestions

The Settings page lets an admin change the active plant and choose the current, standard, or edited plant-care configuration. The five plant-care settings are validated together with all existing safety limits. Profile and configuration are committed in one SQLite transaction; stale configuration changes are rejected.

OpenRouter suggestions are optional and admin-only. Set `OPENROUTER_API_KEY` in the edge environment and optionally set `OPENROUTER_MODEL` (default `google/gemma-4-26b-a4b-it:free`). The edge sends the plant profile, selected settings, recent readings/events and available weather data to OpenRouter when an admin requests a suggestion. Without a key or network the user can still select or edit settings manually. A suggestion is not applied until an admin confirms. OpenRouter output and user input are validated, but sensor percentages are calibrated relative values and an AI suggestion is not a guarantee of suitable plant care.

