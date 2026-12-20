import { z } from 'zod';
import { authenticateEdge } from './auth.js';
import { getUserById } from './config.js';
import { sendTelegramAlert, type TelegramAlert } from './telegram.js';
import type { Env } from './env.js';

const readingPayloadSchema = z.object({
  id: z.number().int().optional(),
  node_id: z.string().min(1).max(100),
  ts: z.string().min(1),
  t: z.number().finite(),
  rh: z.number().finite(),
  light_raw: z.number().int().min(0).max(4095),
  soil_raw: z.number().int().min(0).max(4095),
  soil_pct: z.number().min(0).max(100),
  light_pct: z.number().min(0).max(100),
});

const irrigationEventPayloadSchema = z.object({
  id: z.number().int(),
  ts_start: z.string().min(1),
  ts_end: z.string().nullable(),
  trigger: z.enum(['auto', 'manual']),
  reason: z.string(),
  result: z.enum(['running', 'completed', 'stopped', 'failed', 'aborted']),
});

const alarmPayloadSchema = z.object({
  code: z.string().min(1).max(64),
  severity: z.enum(['warn', 'critical']),
  message: z.string().max(500),
  since: z.string().min(1),
  active: z.boolean(),
  cleared_at: z.string().nullable().optional(),
});

const settingsPayloadSchema = z.object({
  settings: z.record(z.string(), z.unknown()),
  plant_profile: z.record(z.string(), z.unknown()).nullable().optional(),
});

const heartbeatPayloadSchema = z.object({
  ts: z.string().min(1),
  pump_state: z.enum(['on', 'off', 'unknown']),
  db_up: z.boolean(),
  active_alarms: z.array(z.object({
    code: z.string().min(1).max(64),
    severity: z.enum(['warn', 'critical']),
    message: z.string().max(500),
    since: z.string().min(1),
  })).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  plant_profile: z.record(z.string(), z.unknown()).nullable().optional(),
});

const ingestBatchSchema = z.object({
  edge_id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  sent_at: z.string().min(1),
  events: z.array(z.object({
    id: z.number().int(),
    ts: z.string().min(1),
    kind: z.string().min(1).max(64),
    payload: z.unknown(),
  })).min(1).max(100),
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function handleIngest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const edge = await authenticateEdge(env.DB, request.headers.get('Authorization'));
  if (!edge) return jsonResponse({ error: 'unauthorized', message: 'Invalid edge token' }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: 'invalid_request', message: 'Invalid JSON body' }, 400);
  }

  const parsed = ingestBatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: 'invalid_request', message: 'Invalid ingest batch' }, 400);
  }
  const batch = parsed.data;
  if (batch.edge_id !== edge.id) {
    return jsonResponse({ error: 'forbidden', message: 'edge_id does not match token' }, 403);
  }

  const acceptedIds: number[] = [];
  const alerts: TelegramAlert[] = [];
  const nowIso = new Date().toISOString();

  for (const event of batch.events) {
    if (event.kind === 'reading') {
      const r = readingPayloadSchema.safeParse(event.payload);
      if (!r.success) continue;
      const d = r.data;
      await env.DB
        .prepare(
          `INSERT OR IGNORE INTO readings
            (edge_id, outbox_id, node_id, ts, t, rh, light_raw, soil_raw, soil_pct, light_pct)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(edge.id, event.id, d.node_id, d.ts, d.t, d.rh, d.light_raw, d.soil_raw, d.soil_pct, d.light_pct)
        .run();
      acceptedIds.push(event.id);
    } else if (event.kind === 'irrigation_event') {
      const ev = irrigationEventPayloadSchema.safeParse(event.payload);
      if (!ev.success) continue;
      const d = ev.data;
      await env.DB
        .prepare(
          `INSERT INTO irrigation_events (edge_id, event_id, ts_start, ts_end, trigger, reason, result)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(edge_id, event_id) DO UPDATE SET
             ts_start = excluded.ts_start,
             ts_end = excluded.ts_end,
             trigger = excluded.trigger,
             reason = excluded.reason,
             result = excluded.result`,
        )
        .bind(edge.id, d.id, d.ts_start, d.ts_end, d.trigger, d.reason, d.result)
        .run();
      acceptedIds.push(event.id);
    } else if (event.kind === 'alarm') {
      const al = alarmPayloadSchema.safeParse(event.payload);
      if (!al.success) continue;
      const d = al.data;
      const existing = await env.DB
        .prepare('SELECT active FROM alarms WHERE edge_id = ? AND code = ?')
        .bind(edge.id, d.code)
        .first<{ active: number }>();
      const wasActive = existing?.active === 1;
      const nextActive = d.active ? 1 : 0;

      await env.DB
        .prepare(
          `INSERT INTO alarms (edge_id, code, severity, message, since, active, cleared_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(edge_id, code) DO UPDATE SET
             severity = excluded.severity,
             message = excluded.message,
             since = excluded.since,
             active = excluded.active,
             cleared_at = excluded.cleared_at`,
        )
        .bind(edge.id, d.code, d.severity, d.message, d.since, nextActive, d.active ? null : (d.cleared_at ?? nowIso))
        .run();

      if (d.active && !wasActive) {
        alerts.push({
          title: `Alarm Raised: ${d.code}`,
          description: d.message,
          level: d.severity === 'critical' ? 'critical' : 'warn',
          fields: [
            { name: 'Greenhouse', value: `${edge.name} (${edge.id})` },
            { name: 'Severity', value: d.severity },
          ],
        });
      } else if (!d.active && wasActive) {
        alerts.push({
          title: `Alarm Cleared: ${d.code}`,
          description: d.message,
          level: 'ok',
          fields: [
            { name: 'Greenhouse', value: `${edge.name} (${edge.id})` },
          ],
        });
      }
      acceptedIds.push(event.id);
    } else if (event.kind === 'settings') {
      const st = settingsPayloadSchema.safeParse(event.payload);
      if (!st.success) continue;
      await env.DB
        .prepare('UPDATE edges SET settings_json = ?, plant_profile_json = ? WHERE id = ?')
        .bind(
          JSON.stringify(st.data.settings),
          st.data.plant_profile !== undefined ? JSON.stringify(st.data.plant_profile) : null,
          edge.id,
        )
        .run();
      acceptedIds.push(event.id);
    } else if (event.kind === 'heartbeat') {
      const hb = heartbeatPayloadSchema.safeParse(event.payload);
      if (!hb.success) continue;
      const d = hb.data;
      await env.DB
        .prepare(
          `UPDATE edges
           SET pump_state = ?,
               db_up = ?,
               settings_json = COALESCE(?, settings_json),
               plant_profile_json = CASE WHEN ? THEN ? ELSE plant_profile_json END
           WHERE id = ?`,
        )
        .bind(
          d.pump_state,
          d.db_up ? 1 : 0,
          d.settings ? JSON.stringify(d.settings) : null,
          d.plant_profile !== undefined ? 1 : 0,
          d.plant_profile !== undefined ? JSON.stringify(d.plant_profile) : null,
          edge.id,
        )
        .run();
      if (d.active_alarms) {
        for (const a of d.active_alarms) {
          await env.DB
            .prepare(
              `INSERT INTO alarms (edge_id, code, severity, message, since, active, cleared_at)
               VALUES (?, ?, ?, ?, ?, 1, NULL)
               ON CONFLICT(edge_id, code) DO UPDATE SET
                 severity = excluded.severity,
                 message = excluded.message,
                 since = excluded.since,
                 active = 1,
                 cleared_at = NULL`,
            )
            .bind(edge.id, a.code, a.severity, a.message, a.since)
            .run();
        }
      }
      acceptedIds.push(event.id);
    } else {
      // Acknowledge unknown kinds so old/future edge versions cannot stall the queue.
      acceptedIds.push(event.id);
    }
  }

  await env.DB
    .prepare('UPDATE edges SET last_seen_at = ?, offline_notified = 0 WHERE id = ?')
    .bind(nowIso, edge.id)
    .run();

  if (edge.offline_notified === 1) {
    alerts.unshift({
      title: 'Edge Back Online',
      description: `${edge.name} (${edge.id}) has resumed reporting.`,
      level: 'ok',
    });
  }

  if (alerts.length > 0) {
    const owner = await getUserById(env.DB, edge.owner_user_id);
    if (owner && owner.disabled === 0 && owner.telegram_enabled === 1 && owner.telegram_bot_token && owner.telegram_chat_id) {
      const telegramConfig = { botToken: owner.telegram_bot_token, chatId: owner.telegram_chat_id };
      ctx.waitUntil(
        Promise.allSettled(alerts.map((alert) => sendTelegramAlert(telegramConfig, alert))).then(() => undefined),
      );
    }
  }

  return jsonResponse({ accepted_ids: acceptedIds });
}
