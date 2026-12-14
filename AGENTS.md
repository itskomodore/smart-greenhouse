# Repository Guidelines

## Project Structure

- `edge/src/` contains the Node.js service for CoAP ingest, PostgreSQL storage, irrigation control, and the Fastify API. SQL migrations live in `edge/src/db/migrations/`.
- `edge/dashboard/src/` contains the React dashboard. UI components live in `components/`, with API, live state, and formatting helpers in `lib/`. `sim/` generates CoAP sensor readings.
- `firmware/sensor/` and `firmware/sensor-2/` contain ESP-IDF projects. Firmware illustrations live in `firmware/sensor-2/image/`. `deploy/` holds Raspberry Pi installation and systemd files. See [the development guide](docs/DEVELOPMENT.md) for architecture and setup.

## Build and Run

Use Node.js 20+, pnpm, and PostgreSQL 14+ for local database work. Run `pnpm install` in each package you use.

- `cd edge && pnpm install && pnpm dev` builds the dashboard, then starts CoAP on UDP 5683 and HTTP on port 8080. Run `pnpm mock-actuator` in a second edge terminal to simulate the pump.
- The edge serves the dashboard at port 8080. Run `cd edge && pnpm build:dashboard` to rebuild its assets while edge is running.
- `cd sim && pnpm exec tsx sensor-sim.ts --mode drying` sends simulated readings to the local edge.
- Run `cd edge && pnpm build` to produce `dist/main.js` and `dist/dashboard`. Run `idf.py build` from the configured firmware project.

## Coding Style

Use two-space indentation in TypeScript and four spaces in firmware C. Use strict TypeScript, `.js` extensions on relative imports, and PascalCase component filenames such as `PumpPanel.tsx`. Keep irrigation rules pure by passing time in explicitly. Keep dashboard assets local for offline use. Keep tokens and database URLs out of logs and commits.

## Testing

Run `cd edge && pnpm typecheck && pnpm test` to check edge and dashboard. Vitest unit tests use colocated `*.test.ts` files. Put adverse irrigation regressions in `edge/test/scenarios/` using the shared rig and fake clock. Set `DATABASE_URL_TEST` to run the PostgreSQL integration suite.

## Commits and Pull Requests

History includes scoped subjects such as `sensor: add sleepy device firmware, recover from half-moved PSA keys`. Use one focused commit per task with a descriptive subject such as `fix: reject expired pump commands`. Summarize behavior changes and verification in the PR, link related issues, and attach screenshots for visible dashboard changes.
