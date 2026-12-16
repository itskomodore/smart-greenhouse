import { setImmediate } from 'node:timers/promises';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  SETTINGS_DEFAULTS,
  type Alarm,
  type AlarmCode,
  type Command,
  type IrrigationEvent,
  type OutboxRow,
  type Reading,
  type Repo,
  type Settings,
} from '../../types.js';
import { sqliteTransaction } from './sqlite.js';

const SETTINGS_KEYS = Object.keys(SETTINGS_DEFAULTS) as (keyof Settings)[];
const EVENT_FIELDS = ['ts_start', 'ts_end', 'trigger', 'reason', 'result'] as const;
const SQL_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const RETENTION_BATCH = 1000;

type EventRow = IrrigationEvent & { id: number };

export interface SqliteRepoOptions {
  settingsDefaults?: Settings;
}

export class SqliteRepo implements Repo {
  private readonly defaults: Settings;

  constructor(private readonly db: DatabaseSync, opts: SqliteRepoOptions = {}) {
    this.defaults = opts.settingsDefaults ?? SETTINGS_DEFAULTS;
  }

  async insertReading(r: Reading): Promise<void> {
    this.db.prepare(
      `INSERT INTO readings (node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(r.node_id, r.ts, r.t, r.rh, r.light_raw, r.soil_raw, r.soil_pct, r.light_pct);
  }

  async latestReading(node_id?: string): Promise<Reading | null> {
    const row = node_id === undefined
      ? this.db.prepare('SELECT * FROM readings ORDER BY ts DESC LIMIT 1').get()
      : this.db.prepare('SELECT * FROM readings WHERE node_id = ? ORDER BY ts DESC LIMIT 1').get(node_id);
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
         SELECT * FROM readings ${filter} ORDER BY ts DESC LIMIT ?
       ) ORDER BY ts ASC`,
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
    return { ...this.defaults, ...stored };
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

  async upsertCommand(c: Command): Promise<void> {
    this.db.prepare(
      `INSERT INTO commands (id, ts, type, state, expires_at, ack_ts, max_s, attempts, trigger, reason, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         ts = excluded.ts, type = excluded.type, state = excluded.state,
         expires_at = excluded.expires_at, ack_ts = excluded.ack_ts, max_s = excluded.max_s,
         attempts = excluded.attempts, trigger = excluded.trigger, reason = excluded.reason,
         last_error = excluded.last_error`,
    ).run(c.id, c.ts, c.type, c.state, c.expires_at, c.ack_ts, c.max_s, c.attempts, c.trigger, c.reason, c.last_error);
  }

  async getCommand(id: string): Promise<Command | null> {
    return this.db.prepare('SELECT * FROM commands WHERE id = ?').get(id) as unknown as Command | undefined ?? null;
  }

  async openCommands(): Promise<Command[]> {
    return this.db.prepare("SELECT * FROM commands WHERE state IN ('pending','sent') ORDER BY ts ASC")
      .all() as unknown as Command[];
  }

  async insertEvent(e: Omit<IrrigationEvent, 'id'>): Promise<number> {
    const result = this.db.prepare(
      'INSERT INTO irrigation_events (ts_start, ts_end, trigger, reason, result) VALUES (?, ?, ?, ?, ?)',
    ).run(e.ts_start, e.ts_end, e.trigger, e.reason, e.result);
    return Number(result.lastInsertRowid);
  }

  async updateEvent(id: number, patch: Partial<IrrigationEvent>): Promise<void> {
    const fields = EVENT_FIELDS.filter((field) => patch[field] !== undefined);
    if (!fields.length) return;
    const sets = fields.map((field) => `"${field}" = ?`).join(', ');
    this.db.prepare(`UPDATE irrigation_events SET ${sets} WHERE id = ?`)
      .run(...fields.map((field) => patch[field] as SQLInputValue), id);
  }

  async recentEvents(limit: number): Promise<IrrigationEvent[]> {
    return this.db.prepare('SELECT * FROM irrigation_events ORDER BY ts_start DESC LIMIT ?')
      .all(Math.max(1, Math.floor(limit))) as unknown as IrrigationEvent[];
  }

  async openEvent(): Promise<EventRow | null> {
    return this.db.prepare("SELECT * FROM irrigation_events WHERE result = 'running' ORDER BY ts_start DESC LIMIT 1")
      .get() as unknown as EventRow | undefined ?? null;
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
      ? 'SELECT ts_start, ts_end FROM irrigation_events WHERE ts_end > ?'
      : `SELECT ts_start, ts_end FROM irrigation_events WHERE ts_end > ?
         UNION ALL SELECT ts_start, ts_end FROM irrigation_events WHERE result = 'running' AND ts_end IS NULL`;
    let totalMs = 0;
    for (const row of this.db.prepare(query).all(new Date(start).toISOString())) {
      const end = row.ts_end === null ? now : Date.parse(row.ts_end as string);
      const upper = closed ? Math.min(end, now) : end;
      totalMs += Math.max(0, upper - Math.max(Date.parse(row.ts_start as string), start));
    }
    return totalMs / 1000;
  }

  async lastEventEnd(): Promise<string | null> {
    const row = this.db.prepare('SELECT MAX(ts_end) AS end FROM irrigation_events').get();
    return (row?.end as string | null | undefined) ?? null;
  }

  async saveAlarm(alarm: Alarm | { code: AlarmCode; cleared: true }): Promise<void> {
    if ('cleared' in alarm) {
      this.db.prepare(`UPDATE alarms SET active = 0, cleared_at = ${SQL_NOW} WHERE code = ? AND active = 1`)
        .run(alarm.code);
      return;
    }
    this.db.prepare(
      `INSERT INTO alarms (code, since, message, severity, active, cleared_at) VALUES (?, ?, ?, ?, 1, NULL)
       ON CONFLICT(code) DO UPDATE SET
         since = CASE WHEN alarms.active = 1 THEN alarms.since ELSE excluded.since END,
         message = excluded.message, severity = excluded.severity, active = 1, cleared_at = NULL`,
    ).run(alarm.code, alarm.since, alarm.message, alarm.severity);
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
      'SELECT id, ts, kind, payload, sent_at FROM outbox WHERE sent_at IS NULL ORDER BY id ASC LIMIT ?',
    ).all(Math.max(1, Math.floor(limit)));
    return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload as string) }) as unknown as OutboxRow);
  }

  async markOutboxSent(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const placeholders = ids.map(() => '?').join(',');
    this.db.prepare(`UPDATE outbox SET sent_at = ${SQL_NOW} WHERE id IN (${placeholders}) AND sent_at IS NULL`)
      .run(...ids);
  }

  async purgeOlderThan(days: number): Promise<{ readings: number }> {
    const cutoff = new Date(Date.now() - Math.floor(days) * 86400000).toISOString();
    const purge = this.db.prepare('DELETE FROM readings WHERE id IN (SELECT id FROM readings WHERE ts < ? LIMIT ?)');
    let readings = 0;
    while (true) {
      const removed = Number(purge.run(cutoff, RETENTION_BATCH).changes);
      readings += removed;
      if (removed < RETENTION_BATCH) return { readings };
      await setImmediate();
    }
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
