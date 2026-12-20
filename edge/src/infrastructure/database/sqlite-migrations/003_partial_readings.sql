-- A report can lose the SHT41 pair or the ADC pair. Preserve every existing
-- reading and its ID. The migration runner wraps this rebuild in a transaction.
CREATE TABLE readings_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  t REAL,
  rh REAL,
  light_raw INTEGER CHECK(light_raw BETWEEN 0 AND 4095),
  soil_raw INTEGER CHECK(soil_raw BETWEEN 0 AND 4095),
  soil_pct REAL CHECK(soil_pct BETWEEN 0 AND 100),
  light_pct REAL CHECK(light_pct BETWEEN 0 AND 100),
  CHECK ((t IS NULL) = (rh IS NULL)),
  CHECK ((light_raw IS NULL) = (soil_raw IS NULL)),
  CHECK ((soil_raw IS NULL) = (soil_pct IS NULL)),
  CHECK ((light_raw IS NULL) = (light_pct IS NULL)),
  CHECK (t IS NOT NULL OR soil_raw IS NOT NULL)
);

INSERT INTO readings_new (id, node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct)
SELECT id, node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct FROM readings;
-- Retention may have deleted rows, including the highest allocated ID.
UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE(
  (SELECT seq FROM sqlite_sequence WHERE name = 'readings'), 0
)) WHERE name = 'readings_new';
DROP TABLE readings;
ALTER TABLE readings_new RENAME TO readings;
CREATE INDEX readings_ts_idx ON readings(ts DESC);
CREATE INDEX readings_node_ts_idx ON readings(node_id, ts DESC);
