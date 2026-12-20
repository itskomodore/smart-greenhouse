CREATE TABLE IF NOT EXISTS edges (
  edge_id TEXT PRIMARY KEY,
  last_sync TEXT NOT NULL,
  status TEXT NOT NULL CHECK(json_valid(status))
);
CREATE TABLE IF NOT EXISTS receipts (
  edge_id TEXT NOT NULL REFERENCES edges(edge_id),
  event_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY(edge_id, event_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS samples (
  seq INTEGER PRIMARY KEY,
  edge_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  t REAL, rh REAL, soil_pct REAL, light_pct REAL, soil_raw INTEGER, light_raw INTEGER,
  FOREIGN KEY(edge_id,event_id) REFERENCES receipts(edge_id,event_id),
  CHECK(soil_pct BETWEEN 0 AND 100 AND light_pct BETWEEN 0 AND 100)
);
CREATE INDEX IF NOT EXISTS samples_time ON samples(ts);
CREATE INDEX IF NOT EXISTS samples_series ON samples(edge_id,node_id,ts DESC,seq DESC);
CREATE TABLE IF NOT EXISTS nodes (
  edge_id TEXT NOT NULL REFERENCES edges(edge_id),
  node_id TEXT NOT NULL,
  latest_seq INTEGER NOT NULL REFERENCES samples(seq),
  PRIMARY KEY(edge_id,node_id)
);
CREATE TABLE IF NOT EXISTS watering (
  edge_id TEXT NOT NULL REFERENCES edges(edge_id),
  session_id INTEGER NOT NULL,
  ts_start TEXT NOT NULL,
  ts_end TEXT,
  trigger_type TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY(edge_id,session_id,ts_start)
);
CREATE INDEX IF NOT EXISTS watering_history ON watering(edge_id,ts_start DESC);
CREATE TABLE IF NOT EXISTS alarm_log (
  edge_id TEXT NOT NULL REFERENCES edges(edge_id),
  code TEXT NOT NULL,
  since TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL,
  cleared_at TEXT,
  PRIMARY KEY(edge_id,code,since)
);
CREATE INDEX IF NOT EXISTS alarm_history ON alarm_log(edge_id,since DESC);
PRAGMA user_version=2;
