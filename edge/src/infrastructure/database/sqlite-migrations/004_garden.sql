-- Keep display identity separate from the controller's single plant_profile.
CREATE TABLE garden_plants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
  location TEXT NOT NULL DEFAULT '' CHECK(length(location) <= 100),
  species TEXT NOT NULL DEFAULT '' CHECK(length(species) <= 100),
  device_uid TEXT UNIQUE REFERENCES nodes(device_uid) ON DELETE SET NULL
);

CREATE INDEX sensor_messages_retention ON sensor_messages(received_at);
CREATE INDEX outbox_pending_samples ON outbox(ts) WHERE sent_at IS NULL AND kind='v1.reading';
CREATE INDEX outbox_delivered ON outbox(sent_at) WHERE sent_at IS NOT NULL;
CREATE INDEX readings_node_latest ON readings(node_id, ts DESC, id DESC);
DROP INDEX readings_node_ts_idx;
