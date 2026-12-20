-- Make old sensor identities selectable even before the next CoAP report.
INSERT OR IGNORE INTO nodes(device_uid, last_seen_at, created_at)
SELECT node_id, MAX(ts), MIN(ts) FROM readings GROUP BY node_id;

-- Preserve old event history after upgrading to the normalized model.
INSERT OR IGNORE INTO nodes(device_uid, name, created_at)
SELECT 'edge-actuator', 'Main actuator node', MIN(ts_start)
FROM irrigation_events HAVING COUNT(*) > 0;
INSERT OR IGNORE INTO actuators(node_id, actuator_type, channel, name, max_run_seconds, is_active, created_at)
SELECT node_id, 'pump', 'pump', 'Main pump', 60, 1, created_at
FROM nodes WHERE device_uid = 'edge-actuator';
INSERT INTO irrigation_sessions(actuator_id, trigger_type, trigger_reason, started_at, ended_at,
 planned_duration_sec, actual_duration_sec, status, result_note, created_at)
SELECT a.actuator_id, e.trigger, e.reason, e.ts_start, e.ts_end,
 MAX(1, COALESCE(unixepoch(e.ts_end)-unixepoch(e.ts_start),1)),
 MAX(0,unixepoch(e.ts_end)-unixepoch(e.ts_start)),
 CASE WHEN e.result='running' AND EXISTS(SELECT 1 FROM irrigation_sessions WHERE status='running')
 THEN 'aborted' ELSE e.result END, e.reason, e.ts_start
FROM irrigation_events e JOIN nodes n ON n.device_uid='edge-actuator'
JOIN actuators a ON a.node_id=n.node_id AND a.channel='pump'
WHERE NOT EXISTS (SELECT 1 FROM irrigation_sessions s WHERE s.started_at=e.ts_start AND s.trigger_type=e.trigger);
