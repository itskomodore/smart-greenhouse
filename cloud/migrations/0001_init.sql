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
  last_sync TEXT,
  status_json TEXT CHECK(status_json IS NULL OR json_valid(status_json)),
  offline_notified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (owner_user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS edges_owner_idx ON edges(owner_user_id);

CREATE TABLE IF NOT EXISTS receipts (
  edge_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (edge_id, event_id),
  FOREIGN KEY (edge_id) REFERENCES edges(id)
);

CREATE TABLE IF NOT EXISTS samples (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  edge_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  t REAL,
  rh REAL,
  soil_pct REAL,
  light_pct REAL,
  soil_raw INTEGER,
  light_raw INTEGER,
  CHECK(soil_pct IS NULL OR soil_pct BETWEEN 0 AND 100),
  CHECK(light_pct IS NULL OR light_pct BETWEEN 0 AND 100),
  FOREIGN KEY (edge_id, event_id) REFERENCES receipts(edge_id, event_id)
);
CREATE INDEX IF NOT EXISTS samples_series ON samples(edge_id, node_id, ts DESC, seq DESC);

CREATE TABLE IF NOT EXISTS nodes (
  edge_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  latest_seq INTEGER NOT NULL,
  PRIMARY KEY (edge_id, node_id),
  FOREIGN KEY (edge_id) REFERENCES edges(id),
  FOREIGN KEY (latest_seq) REFERENCES samples(seq)
);

CREATE TABLE IF NOT EXISTS watering (
  edge_id TEXT NOT NULL,
  session_id INTEGER NOT NULL,
  ts_start TEXT NOT NULL,
  ts_end TEXT,
  trigger_type TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (edge_id, session_id, ts_start),
  FOREIGN KEY (edge_id) REFERENCES edges(id)
);
CREATE INDEX IF NOT EXISTS watering_history ON watering(edge_id, ts_start DESC);

CREATE TABLE IF NOT EXISTS alarm_log (
  edge_id TEXT NOT NULL,
  code TEXT NOT NULL,
  since TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL,
  cleared_at TEXT,
  PRIMARY KEY (edge_id, code, since),
  FOREIGN KEY (edge_id) REFERENCES edges(id)
);
CREATE INDEX IF NOT EXISTS alarm_history ON alarm_log(edge_id, since DESC);

CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
