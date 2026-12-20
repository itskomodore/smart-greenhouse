# Edge Database Design

## 1. Scope

The Edge database is a local SQLite database owned by the Raspberry Pi service. It is
the source of truth for local telemetry, pump control state, alarms, settings and
authentication. The Edge must continue to monitor and safely stop the pump without a
cloud connection.

The schema is applied by ordered migrations in
`edge/src/infrastructure/database/sqlite-migrations/`. Do not edit a migration that
has already been deployed; add the next numbered migration instead.

## 2. Runtime architecture

```text
CoAP / HTTP / controller
          |
          v
    BufferedRepo
          |
          v
      SqliteRepo
          |
          v
  SQLite file (WAL mode)
```

- `SqliteRepo` contains the SQL queries.
- `BufferedRepo` protects sensor ingest during a temporary database outage.
- `sqlite.ts` opens SQLite and runs migrations.
- `schema_migrations` records applied migration filenames.
- `outbox` stores committed events for optional Edge-to-Cloud delivery.

## 3. Tables

### `readings`

One normalized measurement received from one sensor node.

- `node_id`: payload `id`, or the CoAP source address when the payload has no id.
- `ts`: Edge server receipt time in UTC.
- `t`, `rh`: temperature and relative humidity.
- `light_raw` is the inverted 12-bit light count. `soil_raw` is the unmodified 12-bit soil count.
- `light_pct`, `soil_pct`: normalized values used by the dashboard and irrigation rules.

Migration `003_partial_readings.sql` preserves old rows and IDs. An unavailable SHT41 or ADC group has NULL columns in `readings`. The validated payload in `sensor_messages` retains the nulls and `sensor_readings` contains one row per available metric.

Primary queries are latest reading, time range, and per-node time range. Keep the
indexes on `(ts)` and `(node_id, ts, id)`. Retention deletes both old summaries and old sensor messages, with cascading deletion of their metric rows.

### `garden_plants`

Each plant has a display name, species, location and optional unique reference to `nodes.device_uid`. Removing a plant preserves the device and its measurements. Unassigned sensors appear automatically. The single `plant_profile` used by controller settings remains independent.

### `irrigation_sessions`

One logical pump run. `running` is an open event; `completed`, `stopped`, `failed`
and `aborted` are terminal results. The partial unique index allows at most one
running event at a time.

This table is used for daily runtime limits, minimum interval checks, restart recovery and dashboard history. Migration 005 also copies legacy `irrigation_events`. The importer runs this backfill after copying its snapshot.

### `commands`

The durable lifecycle of an actuator command. The UUID `id` is the idempotency key.
Commands are persisted before network delivery and can be retried, expired or marked
failed after the actuator cannot acknowledge them.

### `settings`

Small key/value configuration store. Values are JSON strings in SQLite. The defaults
are defined in `edge/src/types.ts`; validation belongs in the settings module.

### `alarms`

Current alarm state keyed by alarm code. A row is reactivated when the condition is
present and gets `cleared_at` when the condition disappears. This is not a full alarm
history table; add a separate append-only alarm history table if audit reporting is
required later.

### `weather_forecasts` and `weather_decisions`

Weather snapshots and the irrigation recommendation derived from them. Forecast data
is stored as a JSON array because the Edge only needs to archive and evaluate the
current forecast, not run arbitrary analytics over each rain sample.

### `auth_users` and `auth_sessions`

Local dashboard accounts and hashed session tokens. Passwords and raw session tokens
must never be stored or logged.

### `outbox`

Durable integration queue. A business change and its outbox row must be written in
the same SQLite transaction. Rows are marked sent only after the Cloud gateway
accepts them. Cloud deduplicates on the pair of Edge ID and event UUID.

## 4. How to add a new database feature

For a new entity or field, follow this order:

1. Add `00N_description.sql` under
   `edge/src/infrastructure/database/sqlite-migrations/`.
2. Add or update the TypeScript interface in `edge/src/types.ts` or the relevant
   contract file.
3. Add the repository method to the `Repo` interface.
4. Implement the SQL in `SqliteRepo`.
5. Forward the method in `BufferedRepo` if it is not a sensor-ingest-only operation.
6. Call the repository from the relevant service, not directly from an HTTP route.
7. Add unit/integration tests under `edge/test/`.
8. Run `pnpm typecheck` and `pnpm test` from `edge/`.

Example migration:

```sql
CREATE TABLE device_metadata (
  node_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE INDEX device_metadata_enabled_idx
  ON device_metadata(enabled);
```

Example repository query:

```ts
async findDeviceMetadata(nodeId: string): Promise<DeviceMetadata | null> {
  return this.db.prepare(
    'SELECT * FROM device_metadata WHERE node_id = ?',
  ).get(nodeId) as DeviceMetadata | null;
}
```

## 5. Operational commands

From the repository root:

```powershell
cd edge
pnpm install
pnpm dev
pnpm typecheck
pnpm test
```

The default database file is `edge/greenhouse.sqlite`. It can be inspected with a
SQLite Viewer VS Code extension or DB Browser for SQLite. Useful inspection queries:

```sql
SELECT * FROM schema_migrations ORDER BY name;

SELECT name
FROM sqlite_master
WHERE type = 'table'
ORDER BY name;

SELECT * FROM readings ORDER BY ts DESC LIMIT 20;

SELECT * FROM irrigation_sessions ORDER BY started_at DESC LIMIT 20;

SELECT * FROM outbox WHERE sent_at IS NULL ORDER BY id;
```

## 6. Cloud boundary

[Cloud schema](../cloud/schema.sql) stores site snapshots, sample history, the latest sample per node, irrigation sessions, alarm transitions and durable delivery receipts. The viewer session is local to the Cloud process and expires after eight hours or a restart. The Edge continues operating offline. See [local setup](../README.md#local-cloud-monitor) for activation and retention.
