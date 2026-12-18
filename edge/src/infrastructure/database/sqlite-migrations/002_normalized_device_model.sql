-- 002_normalized_device_model: device registry, normalized telemetry and
-- actuator command history. Keep 001_init.sql immutable.

PRAGMA foreign_keys = ON;

CREATE TABLE nodes (
  node_id           INTEGER PRIMARY KEY AUTOINCREMENT,
  device_uid        TEXT NOT NULL UNIQUE,
  name              TEXT,
  firmware_version  TEXT,
  status            TEXT NOT NULL DEFAULT 'unknown'
                    CHECK (status IN ('online', 'offline', 'unknown')),
  last_seen_at      TEXT,
  is_active         INTEGER NOT NULL DEFAULT 1
                    CHECK (is_active IN (0, 1)),
  created_at        TEXT NOT NULL
);

CREATE TABLE sensor_types (
  sensor_type_id  INTEGER PRIMARY KEY AUTOINCREMENT,
  code            TEXT NOT NULL UNIQUE,
  unit            TEXT NOT NULL,
  valid_min       REAL,
  valid_max       REAL,
  CHECK (valid_min IS NULL OR valid_max IS NULL OR valid_min <= valid_max)
);

CREATE TABLE sensors (
  sensor_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sensor_type_id     INTEGER NOT NULL
                     REFERENCES sensor_types(sensor_type_id),
  node_id            INTEGER NOT NULL
                     REFERENCES nodes(node_id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  calibration_offset REAL NOT NULL DEFAULT 0,
  calibration_scale  REAL NOT NULL DEFAULT 1,
  is_active          INTEGER NOT NULL DEFAULT 1
                     CHECK (is_active IN (0, 1)),
  created_at         TEXT NOT NULL,
  UNIQUE (node_id, sensor_type_id),
  CHECK (calibration_scale <> 0)
);
CREATE INDEX sensors_type_idx ON sensors(sensor_type_id);
CREATE INDEX sensors_node_idx ON sensors(node_id);

CREATE TABLE sensor_messages (
  message_id        TEXT PRIMARY KEY,
  node_id           INTEGER NOT NULL
                    REFERENCES nodes(node_id) ON DELETE CASCADE,
  measured_at       TEXT,
  received_at       TEXT NOT NULL,
  raw_payload       TEXT NOT NULL CHECK (json_valid(raw_payload)),
  processing_status TEXT NOT NULL DEFAULT 'received'
                    CHECK (processing_status IN ('received', 'processed', 'rejected'))
);
CREATE INDEX sensor_messages_node_time_idx
  ON sensor_messages(node_id, received_at DESC);

CREATE TABLE sensor_readings (
  reading_id  INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id  TEXT NOT NULL
              REFERENCES sensor_messages(message_id) ON DELETE CASCADE,
  sensor_id   INTEGER NOT NULL
              REFERENCES sensors(sensor_id) ON DELETE CASCADE,
  value       REAL NOT NULL,
  quality     TEXT NOT NULL DEFAULT 'ok'
              CHECK (quality IN ('ok', 'suspect', 'invalid')),
  measured_at TEXT,
  UNIQUE (message_id, sensor_id)
);
CREATE INDEX sensor_readings_sensor_time_idx
  ON sensor_readings(sensor_id, measured_at DESC);
CREATE INDEX sensor_readings_message_idx
  ON sensor_readings(message_id);

CREATE TABLE actuators (
  actuator_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id          INTEGER NOT NULL
                   REFERENCES nodes(node_id) ON DELETE CASCADE,
  actuator_type    TEXT NOT NULL
                   CHECK (actuator_type IN ('pump', 'valve')),
  channel          TEXT NOT NULL,
  name             TEXT NOT NULL,
  max_run_seconds  INTEGER,
  is_active        INTEGER NOT NULL DEFAULT 1
                   CHECK (is_active IN (0, 1)),
  created_at       TEXT NOT NULL,
  UNIQUE (node_id, channel),
  CHECK (max_run_seconds IS NULL OR max_run_seconds > 0)
);
CREATE INDEX actuators_node_idx ON actuators(node_id);

-- Optional by design: a newly registered actuator may not have a known state yet.
CREATE TABLE actuator_state_current (
  actuator_id         INTEGER PRIMARY KEY
                      REFERENCES actuators(actuator_id) ON DELETE CASCADE,
  desired_state       TEXT NOT NULL
                      CHECK (desired_state IN ('on', 'off', 'unknown')),
  acknowledged_state  TEXT NOT NULL
                      CHECK (acknowledged_state IN ('on', 'off', 'unknown')),
  reported_state      TEXT NOT NULL
                      CHECK (reported_state IN ('on', 'off', 'unknown')),
  desired_at          TEXT,
  acknowledged_at     TEXT,
  reported_at         TEXT
);

CREATE TABLE actuator_state_history (
  history_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  actuator_id   INTEGER NOT NULL
                REFERENCES actuators(actuator_id) ON DELETE CASCADE,
  state_kind    TEXT NOT NULL
                CHECK (state_kind IN ('desired', 'acknowledged', 'reported')),
  old_state     TEXT NOT NULL
                CHECK (old_state IN ('on', 'off', 'unknown')),
  new_state     TEXT NOT NULL
                CHECK (new_state IN ('on', 'off', 'unknown')),
  source        TEXT NOT NULL
                CHECK (source IN ('edge', 'device', 'manual')),
  changed_at    TEXT NOT NULL
);
CREATE INDEX actuator_state_history_idx
  ON actuator_state_history(actuator_id, changed_at DESC);

CREATE TABLE irrigation_rules (
  rule_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sensor_type_id  INTEGER NOT NULL
                  REFERENCES sensor_types(sensor_type_id),
  name            TEXT NOT NULL,
  operator        TEXT NOT NULL
                  CHECK (operator IN ('lt', 'gt', 'between')),
  threshold_low   REAL,
  threshold_high  REAL,
  priority        INTEGER NOT NULL DEFAULT 0,
  is_active       INTEGER NOT NULL DEFAULT 1
                  CHECK (is_active IN (0, 1)),
  updated_at      TEXT NOT NULL,
  CHECK (
    (operator = 'between' AND threshold_low IS NOT NULL AND threshold_high IS NOT NULL
      AND threshold_low <= threshold_high)
    OR (operator IN ('lt', 'gt') AND threshold_low IS NOT NULL)
  ),
  UNIQUE (sensor_type_id, name)
);
CREATE INDEX irrigation_rules_lookup_idx
  ON irrigation_rules(sensor_type_id, is_active, priority DESC);

CREATE TABLE irrigation_sessions (
  session_id           INTEGER PRIMARY KEY AUTOINCREMENT,
  actuator_id          INTEGER NOT NULL
                       REFERENCES actuators(actuator_id),
  rule_id              INTEGER
                       REFERENCES irrigation_rules(rule_id) ON DELETE SET NULL,
  trigger_type         TEXT NOT NULL
                       CHECK (trigger_type IN ('auto', 'manual')),
  trigger_reason       TEXT NOT NULL,
  started_at           TEXT,
  ended_at             TEXT,
  planned_duration_sec INTEGER NOT NULL CHECK (planned_duration_sec > 0),
  actual_duration_sec  INTEGER CHECK (actual_duration_sec IS NULL OR actual_duration_sec >= 0),
  status               TEXT NOT NULL DEFAULT 'scheduled'
                       CHECK (status IN ('scheduled', 'running', 'completed', 'stopped', 'aborted', 'failed')),
  result_note          TEXT,
  created_at           TEXT NOT NULL,
  CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX irrigation_sessions_actuator_idx
  ON irrigation_sessions(actuator_id, started_at DESC);
CREATE INDEX irrigation_sessions_rule_idx
  ON irrigation_sessions(rule_id);
CREATE UNIQUE INDEX irrigation_sessions_one_running
  ON irrigation_sessions(status)
  WHERE status = 'running';

-- `commands` already exists in 001_init.sql and its TEXT primary key is the
-- command UUID used by the current controller. Add the new relationships without
-- replacing the existing table or breaking existing command rows.
ALTER TABLE commands ADD COLUMN actuator_id INTEGER
  REFERENCES actuators(actuator_id) ON DELETE SET NULL;
ALTER TABLE commands ADD COLUMN session_id INTEGER
  REFERENCES irrigation_sessions(session_id) ON DELETE SET NULL;

CREATE INDEX commands_actuator_idx ON commands(actuator_id, ts DESC);
CREATE INDEX commands_session_idx ON commands(session_id, ts DESC);

CREATE TABLE command_attempts (
  attempt_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id     TEXT NOT NULL
                 REFERENCES commands(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  sent_at        TEXT,
  send_result    TEXT NOT NULL
                 CHECK (send_result IN ('pending', 'sent', 'transport_failed', 'timeout')),
  error_code     TEXT,
  error_message  TEXT,
  UNIQUE (command_id, attempt_number)
);
CREATE INDEX command_attempts_command_idx
  ON command_attempts(command_id, attempt_number);

-- Seed the metric types emitted by the current sensor contract. Sensor instances
-- are intentionally not seeded because their node IDs are deployment-specific.
INSERT INTO sensor_types (code, unit, valid_min, valid_max)
VALUES
  ('air_temperature', 'celsius', -40, 85),
  ('air_humidity', 'percent', 0, 100),
  ('light', 'percent', 0, 100),
  ('soil_moisture', 'percent', 0, 100);
