import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  SETTINGS_DEFAULTS,
  type Alarm,
  type AlarmCode,
  type Command,
  type IrrigationEvent,
  type IrrigationResult,
  type OutboxRow,
  type Reading,
  type ReadingIngestMetadata,
  type Repo,
  type Settings,
} from '../../types.js';
import { sqliteTransaction } from './sqlite.js';

const SETTINGS_KEYS = Object.keys(SETTINGS_DEFAULTS) as (keyof Settings)[];
const SQL_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const RETENTION_BATCH = 1000;

type EventRow = IrrigationEvent & { id: number };

export interface SqliteRepoOptions {
  sync?: boolean;
  settingsDefaults?: Settings;
}

export class SqliteRepo implements Repo {
  private readonly sync: boolean;
  private readonly defaults: Settings;

  constructor(private readonly db: DatabaseSync, opts: SqliteRepoOptions = {}) {
    this.sync = opts.sync ?? false;
    this.defaults = opts.settingsDefaults ?? SETTINGS_DEFAULTS;
  }

  /** Called inside the transaction that owns the change. No network on the write path. */
  private publish(kind: string, data: unknown): void {
    if (!this.sync) return;
    const payload = JSON.stringify({ event_id: randomUUID(), data });
    this.db.prepare('INSERT INTO outbox(kind, payload) VALUES (?, ?)').run('v1.' + kind, payload);
  }

  async insertReading(r: Reading, metadata?: ReadingIngestMetadata): Promise<void> {
    sqliteTransaction(this.db, () => {
      if (metadata?.message_id && this.db.prepare('SELECT 1 FROM sensor_messages WHERE message_id=?').get(metadata.message_id)) return;
      this.db.prepare(
        `INSERT INTO readings (node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(r.node_id, r.ts, r.t, r.rh, r.light_raw, r.soil_raw, r.soil_pct, r.light_pct);

      this.db.prepare(
        `INSERT INTO nodes (device_uid, status, last_seen_at, created_at)
         VALUES (?, 'online', ?, ?)
         ON CONFLICT(device_uid) DO UPDATE SET
           status = 'online', last_seen_at = excluded.last_seen_at`,
      ).run(r.node_id, r.ts, r.ts);
      const node = this.db.prepare('SELECT node_id FROM nodes WHERE device_uid = ?').get(r.node_id) as { node_id: number };
      const messageId = metadata?.message_id ?? randomUUID();
      const measuredAt = metadata?.measured_at ?? r.ts;
      const rawPayload = JSON.stringify(metadata?.raw_payload ?? {
        t: r.t,
        rh: r.rh,
        light: r.light_raw,
        soil: r.soil_raw,
      });
      this.db.prepare(
        `INSERT INTO sensor_messages
           (message_id, node_id, measured_at, received_at, raw_payload, processing_status)
         VALUES (?, ?, ?, ?, ?, 'processed')`,
      ).run(messageId, node.node_id, measuredAt, r.ts, rawPayload);

      const insertSensor = this.db.prepare(
        `INSERT INTO sensors (sensor_type_id, node_id, name, created_at)
         SELECT sensor_type_id, ?, ?, ?
         FROM sensor_types WHERE code = ?
         ON CONFLICT(node_id, sensor_type_id) DO NOTHING`,
      );
      const insertReading = this.db.prepare(
        `INSERT INTO sensor_readings (message_id, sensor_id, value, quality, measured_at)
         SELECT ?, s.sensor_id, ?, ?, ?
         FROM sensors s
         JOIN sensor_types st ON st.sensor_type_id = s.sensor_type_id
         WHERE s.node_id = ? AND st.code = ?`,
      );
      const metrics = [
        ['air_temperature', 'Air temperature', r.t],
        ['air_humidity', 'Air humidity', r.rh],
        ['light', 'Light', r.light_pct],
        ['soil_moisture', 'Soil moisture', r.soil_pct],
      ] as const;
      for (const [code, name, value] of metrics) {
        if (value === null) continue;
        insertSensor.run(node.node_id, name, r.ts, code);
        insertReading.run(messageId, value, 'ok', measuredAt, node.node_id, code);
      }
      this.publish('reading', r);
    });
  }

  async latestReading(node_id?: string): Promise<Reading | null> {
    const row = node_id === undefined
      ? this.db.prepare('SELECT * FROM readings ORDER BY ts DESC, id DESC LIMIT 1').get()
      : this.db.prepare('SELECT * FROM readings WHERE node_id = ? ORDER BY ts DESC, id DESC LIMIT 1').get(node_id);
    return row as unknown as Reading | undefined ?? null;
  }

  /** Returns the newest rows in an inclusive time range, ordered oldest first. */
  async readings(q: { from?: string; to?: string; limit?: number; node_id?: string }): Promise<Reading[]> {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (q.node_id !== undefined) { where.push('node_id = ?'); params.push(q.node_id); }
    if (q.from !== undefined) { where.push('ts >= ?'); params.push(q.from); }
    if (q.to !== undefined) { where.push('ts <= ?'); params.push(q.to); }
    params.push(Math.min(Math.max(1, Math.floor(q.limit ?? 1000)), 5000));
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.db.prepare(
      `SELECT * FROM (
         SELECT * FROM readings ${filter} ORDER BY ts DESC, id DESC LIMIT ?
       ) ORDER BY ts ASC, id ASC`,
    ).all(...params) as unknown as Reading[];
  }

  async nodeLastSeen(): Promise<Record<string, string>> {
    const rows = this.db.prepare('SELECT node_id, MAX(ts) AS ts FROM readings GROUP BY node_id').all();
    return Object.fromEntries(rows.map((row) => [row.node_id as string, row.ts as string]));
  }

  async getSettings(): Promise<Settings> {
    const stored: Record<string, unknown> = {};
    for (const row of this.db.prepare('SELECT key, value FROM settings').all()) {
      if ((SETTINGS_KEYS as string[]).includes(row.key as string)) {
        stored[row.key as string] = JSON.parse(row.value as string);
      }
    }
    const settings = { ...this.defaults, ...stored };
    const rule = this.db.prepare("SELECT threshold_low, threshold_high, is_active FROM irrigation_rules WHERE name = 'default-soil-moisture'").get();
    if (!rule || rule.threshold_low !== settings.low_threshold || rule.threshold_high !== settings.high_threshold ||
        rule.is_active !== Number(settings.auto_enabled)) this.ensureDefaultIrrigationRule(settings);
    return settings;
  }

  async putSettings(patch: Partial<Settings>): Promise<Settings> {
    sqliteTransaction(this.db, () => {
      const stmt = this.db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ${SQL_NOW})
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      );
      for (const key of SETTINGS_KEYS) {
        if (patch[key] !== undefined) stmt.run(key, JSON.stringify(patch[key]));
      }
    });
    return this.getSettings();
  }

  async upsertCommand(c: Command, observed?: 'on' | 'off'): Promise<void> {
    sqliteTransaction(this.db, () => {
      const actuatorId = this.ensureDefaultPump(c.ts);
      this.db.prepare(
        `INSERT INTO commands (id, ts, type, state, expires_at, ack_ts, max_s, attempts, trigger, reason, last_error, actuator_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           ts = excluded.ts, type = excluded.type, state = excluded.state,
           expires_at = excluded.expires_at, ack_ts = excluded.ack_ts, max_s = excluded.max_s,
           attempts = excluded.attempts, trigger = excluded.trigger, reason = excluded.reason,
           last_error = excluded.last_error, actuator_id = COALESCE(commands.actuator_id, excluded.actuator_id)`,
      ).run(c.id, c.ts, c.type, c.state, c.expires_at, c.ack_ts, c.max_s, c.attempts, c.trigger, c.reason, c.last_error, actuatorId);
      if (c.attempts > 0) {
        const sendResult = c.state === 'acked' || (c.state === 'sent' && !c.last_error)
          ? 'sent' : /timeout|timed out|no acknowledgement/i.test(c.last_error ?? '') ? 'timeout' : 'transport_failed';
        this.db.prepare(
          `INSERT INTO command_attempts
             (command_id, attempt_number, sent_at, send_result, error_message)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(command_id, attempt_number) DO UPDATE SET
             send_result=excluded.send_result, error_message=excluded.error_message`,
        ).run(c.id, c.attempts, new Date().toISOString(), sendResult, c.last_error);
      }
      if (c.type === 'pump_query' && observed && c.state === 'acked') {
        const last = this.db.prepare('SELECT reported_state FROM actuator_state_current WHERE actuator_id=?').get(actuatorId);
        if (last?.reported_state !== observed) {
          this.db.prepare(`INSERT INTO actuator_state_history(actuator_id,state_kind,old_state,new_state,source,changed_at)
            VALUES (?,'reported',?,?,'device',?)`).run(actuatorId, last?.reported_state ?? 'unknown', observed, c.ack_ts ?? c.ts);
        }
        this.db.prepare(`INSERT INTO actuator_state_current(actuator_id,desired_state,acknowledged_state,reported_state,reported_at)
          VALUES (?,'unknown','unknown',?,?)
          ON CONFLICT(actuator_id) DO UPDATE SET reported_state=excluded.reported_state, reported_at=excluded.reported_at`)
          .run(actuatorId, observed, c.ack_ts ?? c.ts);
      }
      if (c.type === 'pump_on' || c.type === 'pump_off') {
        const desired = c.type === 'pump_on' ? 'on' : 'off';
        const acknowledged = c.state === 'acked' ? observed ?? 'unknown' : 'unknown';
        const current = this.db.prepare(
          'SELECT desired_state, acknowledged_state, reported_state, reported_at FROM actuator_state_current WHERE actuator_id = ?',
        ).get(actuatorId) as {
          desired_state: string;
          acknowledged_state: string;
          reported_state: string;
          reported_at: string | null;
        } | undefined;
        const reported = observed ?? current?.reported_state ?? 'unknown';
        const source = c.trigger === 'manual' ? 'manual' : 'edge';
        if (current?.desired_state !== desired) {
          this.db.prepare(
            `INSERT INTO actuator_state_history
               (actuator_id, state_kind, old_state, new_state, source, changed_at)
             VALUES (?, 'desired', ?, ?, ?, ?)`,
          ).run(actuatorId, current?.desired_state ?? 'unknown', desired, source, c.ts);
        }
        if (c.state === 'acked' && current?.acknowledged_state !== acknowledged) {
          this.db.prepare(
            `INSERT INTO actuator_state_history
               (actuator_id, state_kind, old_state, new_state, source, changed_at)
             VALUES (?, 'acknowledged', ?, ?, 'device', ?)`,
          ).run(actuatorId, current?.acknowledged_state ?? 'unknown', acknowledged, c.ack_ts ?? c.ts);
        }
        if (c.state === 'acked' && current?.reported_state !== reported) {
          this.db.prepare(
            `INSERT INTO actuator_state_history
               (actuator_id, state_kind, old_state, new_state, source, changed_at)
             VALUES (?, 'reported', ?, ?, 'device', ?)`,
          ).run(actuatorId, current?.reported_state ?? 'unknown', reported, c.ack_ts ?? c.ts);
        }
        this.db.prepare(
          `INSERT INTO actuator_state_current
             (actuator_id, desired_state, acknowledged_state, reported_state,
              desired_at, acknowledged_at, reported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(actuator_id) DO UPDATE SET
             desired_state = excluded.desired_state,
             acknowledged_state = excluded.acknowledged_state,
             reported_state = excluded.reported_state,
             desired_at = excluded.desired_at,
             acknowledged_at = excluded.acknowledged_at,
             reported_at = excluded.reported_at`,
        ).run(
          actuatorId,
          desired,
          acknowledged,
          reported,
          c.ts,
          c.ack_ts,
          c.state === 'acked' ? c.ack_ts : current?.reported_at ?? null,
        );
      }
    });
  }

  async getCommand(id: string): Promise<Command | null> {
    return this.db.prepare('SELECT * FROM commands WHERE id = ?').get(id) as unknown as Command | undefined ?? null;
  }

  async openCommands(): Promise<Command[]> {
    return this.db.prepare("SELECT * FROM commands WHERE state IN ('pending','sent') ORDER BY ts ASC")
      .all() as unknown as Command[];
  }

  async insertEvent(e: Omit<IrrigationEvent, 'id'>, startCommandId?: string): Promise<number> {
    return sqliteTransaction(this.db, () => {
      const start = startCommandId ? this.db.prepare("SELECT max_s, session_id FROM commands WHERE id=? AND type='pump_on'").get(startCommandId) : null;
      if (start?.session_id != null) return Number(start.session_id);
      const actuatorId = this.ensureDefaultPump(e.ts_start);
      const ruleId = e.trigger === 'auto'
        ? (this.db.prepare(
          "SELECT rule_id FROM irrigation_rules WHERE name = 'default-soil-moisture' AND is_active = 1 LIMIT 1",
        ).get() as { rule_id: number } | undefined)?.rule_id ?? null
        : null;
      const result = this.db.prepare(
        `INSERT INTO irrigation_sessions
          (actuator_id, rule_id, trigger_type, trigger_reason, started_at, ended_at,
           planned_duration_sec, actual_duration_sec, status, result_note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        actuatorId,
        ruleId,
        e.trigger,
        e.reason,
        e.ts_start,
        e.ts_end,
        start?.max_s ?? Math.max(1, durationSeconds(e.ts_start, e.ts_end) ?? this.defaults.max_run_s),
        durationSeconds(e.ts_start, e.ts_end),
        sessionStatus(e.result),
        e.reason,
        e.ts_start,
      );
      const id = Number(result.lastInsertRowid);
      if (start && startCommandId) this.db.prepare('UPDATE commands SET session_id=? WHERE id=?').run(id, startCommandId);
      this.publish('irrigation', { ...e, id });
      return id;
    });
  }

  async updateEvent(id: number, patch: Partial<IrrigationEvent>): Promise<void> {
    const current = this.db.prepare('SELECT started_at, ended_at, status, trigger_type, trigger_reason FROM irrigation_sessions WHERE session_id = ?')
      .get(id) as { started_at: string; ended_at: string | null; status: string; trigger_type: string; trigger_reason: string } | undefined;
    if (!current) return;
    const startedAt = patch.ts_start ?? current.started_at;
    const endedAt = patch.ts_end ?? current.ended_at;
    const status = patch.result === undefined ? current.status : sessionStatus(patch.result);
    const reason = patch.reason;
    sqliteTransaction(this.db, () => {
      this.db.prepare(
        `UPDATE irrigation_sessions SET
           started_at = ?, ended_at = ?, status = ?, trigger_reason = COALESCE(?, trigger_reason),
           actual_duration_sec = ?,
           result_note = COALESCE(?, result_note)
         WHERE session_id = ?`,
      ).run(startedAt, endedAt, status, reason ?? null, durationSeconds(startedAt, endedAt), reason ?? null, id);
      this.publish('irrigation', {
        id, ts_start: startedAt, ts_end: endedAt, trigger: current.trigger_type,
        reason: reason ?? current.trigger_reason, result: status,
      });
    });
  }

  async recentEvents(limit: number): Promise<IrrigationEvent[]> {
    const rows = this.db.prepare(
      `SELECT session_id AS id, started_at AS ts_start, ended_at AS ts_end,
              trigger_type AS trigger, trigger_reason AS reason, status AS result
       FROM irrigation_sessions ORDER BY started_at DESC LIMIT ?`,
    ).all(Math.max(1, Math.floor(limit)));
    return rows as unknown as IrrigationEvent[];
  }

  async openEvent(): Promise<EventRow | null> {
    return this.db.prepare(
      `SELECT session_id AS id, started_at AS ts_start, ended_at AS ts_end,
              trigger_type AS trigger, trigger_reason AS reason, status AS result
       FROM irrigation_sessions WHERE status = 'running'
       ORDER BY started_at DESC LIMIT 1`,
    ).get() as unknown as EventRow | undefined ?? null;
  }

  async runtimeSecondsSince(since: string): Promise<number> {
    return this.runtime(since, false);
  }

  async closedRuntimeSecondsSince(since: string): Promise<number> {
    return this.runtime(since, true);
  }

  private runtime(since: string, closed: boolean): number {
    const now = Date.now();
    const start = Date.parse(since);
    const query = closed
      ? 'SELECT started_at AS ts_start, ended_at AS ts_end FROM irrigation_sessions WHERE ended_at > ?'
      : `SELECT started_at AS ts_start, ended_at AS ts_end FROM irrigation_sessions WHERE ended_at > ?
         UNION ALL SELECT started_at AS ts_start, ended_at AS ts_end FROM irrigation_sessions WHERE status = 'running' AND ended_at IS NULL`;
    let totalMs = 0;
    for (const row of this.db.prepare(query).all(new Date(start).toISOString())) {
      const end = row.ts_end === null ? now : Date.parse(row.ts_end as string);
      const upper = closed ? Math.min(end, now) : end;
      totalMs += Math.max(0, upper - Math.max(Date.parse(row.ts_start as string), start));
    }
    return totalMs / 1000;
  }

  async lastEventEnd(): Promise<string | null> {
    const row = this.db.prepare('SELECT MAX(ended_at) AS end FROM irrigation_sessions').get();
    return (row?.end as string | null | undefined) ?? null;
  }

  async saveAlarm(alarm: Alarm | { code: AlarmCode; cleared: true }): Promise<void> {
    sqliteTransaction(this.db, () => {
      const changed = 'cleared' in alarm
        ? this.db.prepare(`UPDATE alarms SET active = 0, cleared_at = ${SQL_NOW}
            WHERE code = ? AND active = 1`).run(alarm.code)
        : this.db.prepare(
          `INSERT INTO alarms (code, since, message, severity, active, cleared_at) VALUES (?, ?, ?, ?, 1, NULL)
           ON CONFLICT(code) DO UPDATE SET
             since = CASE WHEN alarms.active = 1 THEN alarms.since ELSE excluded.since END,
             message = excluded.message, severity = excluded.severity, active = 1, cleared_at = NULL
           WHERE alarms.active=0 OR alarms.message<>excluded.message OR alarms.severity<>excluded.severity`,
        ).run(alarm.code, alarm.since, alarm.message, alarm.severity);
      if (this.sync && changed.changes) {
        this.publish('alarm', this.db.prepare('SELECT code,since,message,severity,cleared_at FROM alarms WHERE code=?').get(alarm.code));
      }
    });
  }

  async activeAlarms(): Promise<Alarm[]> {
    return this.db.prepare('SELECT code, since, message, severity FROM alarms WHERE active = 1 ORDER BY since ASC')
      .all() as unknown as Alarm[];
  }

  async enqueueOutbox(kind: string, payload: unknown): Promise<void> {
    this.db.prepare('INSERT INTO outbox (kind, payload) VALUES (?, ?)').run(kind, JSON.stringify(payload));
  }

  async pendingOutbox(limit: number): Promise<OutboxRow[]> {
    const rows = this.db.prepare(
      this.sync
        ? "SELECT * FROM outbox WHERE sent_at IS NULL AND kind IN ('v1.reading','v1.irrigation','v1.alarm') ORDER BY id LIMIT ?"
        : 'SELECT id, ts, kind, payload, sent_at FROM outbox WHERE sent_at IS NULL ORDER BY id ASC LIMIT ?',
    ).all(Math.max(1, Math.floor(limit)));
    return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload as string) }) as unknown as OutboxRow);
  }

  async markOutboxSent(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const placeholders = ids.map(() => '?').join(',');
    this.db.prepare(`UPDATE outbox SET sent_at = ${SQL_NOW} WHERE id IN (${placeholders}) AND sent_at IS NULL`)
      .run(...ids);
  }

  /** Bounded batches leave unrelated legacy messages and unacknowledged control events intact. */
  pruneCloudQueue(): number {
    this.db.prepare(`DELETE FROM outbox WHERE id IN (
      SELECT id FROM outbox WHERE sent_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')
      AND kind IN ('v1.reading','v1.irrigation','v1.alarm') LIMIT 2000
    )`).run();
    return Number(this.db.prepare(`DELETE FROM outbox WHERE id IN (
      SELECT id FROM outbox WHERE sent_at IS NULL AND kind='v1.reading'
      AND ts < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days') LIMIT 2000
    )`).run().changes);
  }

  async purgeOlderThan(days: number): Promise<{ readings: number }> {
    const cutoff = new Date(Date.now() - Math.floor(days) * 86400000).toISOString();
    // The FK cascade removes per-metric rows. Also drain any older orphans from past releases.
    const messages = this.db.prepare('DELETE FROM sensor_messages WHERE message_id IN (SELECT message_id FROM sensor_messages WHERE received_at < ? LIMIT ?)');
    const purge = this.db.prepare('DELETE FROM readings WHERE id IN (SELECT id FROM readings WHERE ts < ? LIMIT ?)');
    let readings = 0;
    while (true) {
      const [removed, normalized] = sqliteTransaction(this.db, () => [
        Number(purge.run(cutoff, RETENTION_BATCH).changes),
        Number(messages.run(cutoff, RETENTION_BATCH).changes),
      ]);
      readings += removed;
      if (removed < RETENTION_BATCH && normalized < RETENTION_BATCH) return { readings };
      await setImmediate();
    }
  }

  /** The current deployment has one pump. Keep its registry row stable for normalized commands/sessions. */
  private ensureDefaultPump(now: string): number {
    this.db.prepare(
      `INSERT INTO nodes (device_uid, name, status, last_seen_at, is_active, created_at)
       VALUES ('edge-actuator', 'Main actuator node', 'unknown', NULL, 1, ?)
       ON CONFLICT(device_uid) DO NOTHING`,
    ).run(now);
    const node = this.db.prepare("SELECT node_id FROM nodes WHERE device_uid = 'edge-actuator'")
      .get() as { node_id: number };
    this.db.prepare(
      `INSERT INTO actuators
         (node_id, actuator_type, channel, name, max_run_seconds, is_active, created_at)
       VALUES (?, 'pump', 'pump', 'Main pump', 60, 1, ?)
       ON CONFLICT(node_id, channel) DO NOTHING`,
    ).run(node.node_id, now);
    const actuator = this.db.prepare(
      "SELECT actuator_id FROM actuators WHERE node_id = ? AND channel = 'pump'",
    ).get(node.node_id) as { actuator_id: number };
    return actuator.actuator_id;
  }

  private ensureDefaultIrrigationRule(settings: Settings): void {
    sqliteTransaction(this.db, () => {
      this.db.prepare(
        `INSERT INTO irrigation_rules
           (sensor_type_id, name, operator, threshold_low, threshold_high,
            priority, is_active, updated_at)
         SELECT sensor_type_id, 'default-soil-moisture', 'between', ?, ?, 100, ?, ?
         FROM sensor_types WHERE code = 'soil_moisture'
         ON CONFLICT(sensor_type_id, name) DO UPDATE SET
           threshold_low = excluded.threshold_low,
           threshold_high = excluded.threshold_high,
           is_active = excluded.is_active,
           updated_at = excluded.updated_at`,
      ).run(settings.low_threshold, settings.high_threshold, settings.auto_enabled ? 1 : 0, new Date().toISOString());
    });
  }

  async ping(): Promise<boolean> {
    try {
      this.db.prepare('SELECT 1 FROM schema_migrations LIMIT 1').get();
      return true;
    } catch {
      return false;
    }
  }
}

function sessionStatus(result: IrrigationResult): 'running' | 'completed' | 'stopped' | 'aborted' | 'failed' {
  return result;
}

function durationSeconds(start: string, end: string | null): number | null {
  if (end === null) return null;
  return Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
}
