CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0, 1)),
  telegram_enabled INTEGER NOT NULL DEFAULT 0 CHECK(telegram_enabled IN (0, 1)),
  telegram_bot_token TEXT NOT NULL DEFAULT '',
  telegram_chat_id TEXT NOT NULL DEFAULT '',
  offline_threshold_min INTEGER NOT NULL DEFAULT 5,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS edges (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_seen_at TEXT,
  offline_notified INTEGER NOT NULL DEFAULT 0,
  pump_state TEXT,
  db_up INTEGER,
  settings_json TEXT,
  plant_profile_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (owner_user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS edges_owner_idx ON edges(owner_user_id);

CREATE TABLE IF NOT EXISTS readings (
  edge_id TEXT NOT NULL,
  outbox_id INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  t REAL NOT NULL,
  rh REAL NOT NULL,
  light_raw INTEGER NOT NULL,
  soil_raw INTEGER NOT NULL,
  soil_pct REAL NOT NULL,
  light_pct REAL NOT NULL,
  PRIMARY KEY (edge_id, outbox_id),
  FOREIGN KEY (edge_id) REFERENCES edges(id)
);
CREATE INDEX IF NOT EXISTS readings_edge_ts_idx ON readings(edge_id, ts DESC);

CREATE TABLE IF NOT EXISTS irrigation_events (
  edge_id TEXT NOT NULL,
  event_id INTEGER NOT NULL,
  ts_start TEXT NOT NULL,
  ts_end TEXT,
  trigger TEXT NOT NULL,
  reason TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (edge_id, event_id),
  FOREIGN KEY (edge_id) REFERENCES edges(id)
);
CREATE INDEX IF NOT EXISTS irrigation_events_edge_start_idx ON irrigation_events(edge_id, ts_start DESC);

CREATE TABLE IF NOT EXISTS alarms (
  edge_id TEXT NOT NULL,
  code TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  since TEXT NOT NULL,
  active INTEGER NOT NULL,
  cleared_at TEXT,
  PRIMARY KEY (edge_id, code),
  FOREIGN KEY (edge_id) REFERENCES edges(id)
);

CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
