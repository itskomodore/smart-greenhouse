CREATE TABLE readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  t REAL NOT NULL,
  rh REAL NOT NULL,
  light_raw INTEGER NOT NULL CHECK(light_raw BETWEEN 0 AND 4095),
  soil_raw INTEGER NOT NULL CHECK(soil_raw BETWEEN 0 AND 4095),
  soil_pct REAL NOT NULL CHECK(soil_pct BETWEEN 0 AND 100),
  light_pct REAL NOT NULL CHECK(light_pct BETWEEN 0 AND 100)
);
CREATE INDEX readings_ts_idx ON readings(ts DESC);
CREATE INDEX readings_node_ts_idx ON readings(node_id, ts DESC);

CREATE TABLE irrigation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_start TEXT NOT NULL,
  ts_end TEXT,
  trigger TEXT NOT NULL CHECK(trigger IN ('auto','manual')),
  reason TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('running','completed','stopped','failed','aborted'))
);
CREATE INDEX irrigation_events_start_idx ON irrigation_events(ts_start DESC);
CREATE INDEX irrigation_events_end_idx ON irrigation_events(ts_end) WHERE ts_end IS NOT NULL;
CREATE UNIQUE INDEX irrigation_one_running ON irrigation_events(result) WHERE result = 'running';

CREATE TABLE commands (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('pump_on','pump_off','pump_query')),
  state TEXT NOT NULL CHECK(state IN ('pending','sent','acked','failed','expired')),
  expires_at TEXT NOT NULL,
  ack_ts TEXT,
  max_s INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  trigger TEXT NOT NULL DEFAULT 'auto' CHECK(trigger IN ('auto','manual','recovery')),
  reason TEXT NOT NULL DEFAULT '',
  last_error TEXT
);
CREATE INDEX commands_open_idx ON commands(state) WHERE state IN ('pending','sent');
CREATE INDEX commands_ts_idx ON commands(ts DESC);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE alarms (
  code TEXT PRIMARY KEY,
  since TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('warn','critical')),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  cleared_at TEXT
);

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX outbox_unsent_idx ON outbox(id) WHERE sent_at IS NULL;

CREATE TABLE weather_forecasts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fetched_at TEXT NOT NULL UNIQUE,
  period_start TEXT,
  period_end TEXT,
  rain_samples TEXT NOT NULL CHECK(json_valid(rain_samples) AND json_type(rain_samples) = 'array'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK((period_start IS NULL AND period_end IS NULL) OR period_end >= period_start)
);

CREATE TABLE weather_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK(mode IN ('disabled','observe','enabled')),
  forecast_status TEXT NOT NULL CHECK(forecast_status IN ('disabled','unavailable','fresh','stale')),
  forecast_fetched_at TEXT,
  recommendation TEXT NOT NULL CHECK(recommendation IN ('threshold','defer')),
  reason TEXT NOT NULL,
  defer_until TEXT,
  evaluated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX weather_decisions_evaluated_idx ON weather_decisions(evaluated_at DESC, id DESC);
CREATE INDEX weather_decisions_forecast_idx ON weather_decisions(forecast_fetched_at DESC);

CREATE TABLE auth_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK(role IN ('viewer','operator','admin')),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 1 CHECK(must_change_password IN (0,1)),
  password_hash TEXT NOT NULL
);

CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id);
CREATE INDEX auth_sessions_expiry_idx ON auth_sessions(expires_at);
