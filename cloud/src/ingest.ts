import { z } from 'zod';
import { authenticateEdge } from './auth.js';
import { getUserById } from './config.js';
import type { Env } from './env.js';
import { sendTelegramAlert, type TelegramAlert } from './telegram.js';

const uidSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const timestampSchema = z.string().datetime().transform((value) => new Date(value).toISOString());
const percentSchema = z.number().min(0).max(100);
const adcSchema = z.number().int().min(0).max(4095).nullable();

const readingSchema = z
  .object({
    node_id: z.string().min(1).max(64),
    ts: timestampSchema,
    t: z.number().finite().nullable(),
    rh: percentSchema.nullable(),
    soil_pct: percentSchema.nullable(),
    light_pct: percentSchema.nullable(),
    soil_raw: adcSchema,
    light_raw: adcSchema,
  })
  .refine(
    (r) =>
      (r.t === null) === (r.rh === null) &&
      (r.soil_pct === null) === (r.light_pct === null) &&
      (r.soil_raw === null) === (r.soil_pct === null) &&
      (r.light_raw === null) === (r.light_pct === null) &&
      (r.soil_pct !== null || r.t !== null),
  );

const irrigationSchema = z.object({
  id: z.number().int().positive(),
  ts_start: timestampSchema,
  ts_end: timestampSchema.nullable(),
  trigger: z.enum(['manual', 'auto']),
  result: z.enum(['running', 'completed', 'failed', 'stopped', 'aborted']),
  reason: z.string().max(2048),
});

const alarmBaseSchema = z.object({
  code: z.string().min(1).max(80),
  message: z.string().max(2048),
  since: timestampSchema,
  severity: z.enum(['warn', 'critical']),
});

const eventEnvelope = <K extends string, S extends z.ZodTypeAny>(kind: K, schema: S) =>
  z.object({
    kind: z.literal(kind),
    payload: z.object({
      event_id: z.string().uuid(),
      data: schema,
    }),
  });

const batchSchema = z.object({
  edge_id: uidSchema,
  status: z.object({
    pump: z.enum(['unknown', 'on', 'off']),
    db: z.boolean(),
    auto: z.boolean(),
    low: percentSchema,
    high: percentSchema,
    stale_s: z.number().positive(),
    alarms: z.array(alarmBaseSchema).max(64),
  }),
  events: z
    .array(
      z.discriminatedUnion('kind', [
        eventEnvelope('v1.reading', readingSchema),
        eventEnvelope('v1.irrigation', irrigationSchema),
        eventEnvelope('v1.alarm', alarmBaseSchema.extend({ cleared_at: timestampSchema.nullable() })),
      ]),
    )
    .max(100),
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

  const parsed = batchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: 'invalid_request', message: 'Invalid batch' }, 400);
  }
  const batch = parsed.data;
  if (batch.edge_id !== edge.id) {
    return jsonResponse({ error: 'forbidden', message: 'edge_id does not match token' }, 403);
  }

  const nowIso = new Date().toISOString();
  const alerts: TelegramAlert[] = [];

  await env.DB
    .prepare('UPDATE edges SET last_sync = ?, status_json = ?, offline_notified = 0 WHERE id = ?')
    .bind(nowIso, JSON.stringify(batch.status), edge.id)
    .run();

  for (const ev of batch.events) {
    const eventId = ev.payload.event_id;
    const claim = await env.DB
      .prepare('INSERT INTO receipts (edge_id, event_id, received_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .bind(edge.id, eventId, nowIso)
      .run();
    if (Number(claim.meta?.changes ?? 0) === 0) continue;

    if (ev.kind === 'v1.reading') {
      const r = ev.payload.data;
      const inserted = await env.DB
        .prepare(
          `INSERT INTO samples (edge_id, event_id, node_id, ts, t, rh, soil_pct, light_pct, soil_raw, light_raw)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(edge.id, eventId, r.node_id, r.ts, r.t, r.rh, r.soil_pct, r.light_pct, r.soil_raw, r.light_raw)
        .run();
      const seq = Number(inserted.meta?.last_row_id ?? 0);
      if (seq > 0) {
        await env.DB
          .prepare(
            `INSERT INTO nodes (edge_id, node_id, latest_seq) VALUES (?, ?, ?)
             ON CONFLICT(edge_id, node_id) DO UPDATE SET latest_seq = excluded.latest_seq
             WHERE (SELECT ts FROM samples WHERE seq = nodes.latest_seq) <= ?`,
          )
          .bind(edge.id, r.node_id, seq, r.ts)
          .run();
      }
    } else if (ev.kind === 'v1.irrigation') {
      const w = ev.payload.data;
      await env.DB
        .prepare(
          `INSERT INTO watering (edge_id, session_id, ts_start, ts_end, trigger_type, result, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(edge_id, session_id, ts_start) DO UPDATE SET
             ts_end = excluded.ts_end,
             result = excluded.result,
             reason = excluded.reason
           WHERE watering.result = 'running' OR excluded.ts_end > watering.ts_end`,
        )
        .bind(edge.id, w.id, w.ts_start, w.ts_end, w.trigger, w.result, w.reason)
        .run();
    } else if (ev.kind === 'v1.alarm') {
      const a = ev.payload.data;
      const existing = await env.DB
        .prepare('SELECT cleared_at FROM alarm_log WHERE edge_id = ? AND code = ? AND since = ?')
        .bind(edge.id, a.code, a.since)
        .first<{ cleared_at: string | null }>();

      await env.DB
        .prepare(
          `INSERT INTO alarm_log (edge_id, code, since, message, severity, cleared_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(edge_id, code, since) DO UPDATE SET
             cleared_at = excluded.cleared_at,
             message = excluded.message,
             severity = excluded.severity
           WHERE alarm_log.cleared_at IS NULL`,
        )
        .bind(edge.id, a.code, a.since, a.message, a.severity, a.cleared_at)
        .run();

      if (a.cleared_at === null && !existing) {
        alerts.push({
          title: `Alarm Raised: ${a.code}`,
          description: a.message,
          level: a.severity === 'critical' ? 'critical' : 'warn',
          fields: [
            { name: 'Greenhouse', value: `${edge.name} (${edge.id})` },
            { name: 'Severity', value: a.severity },
          ],
        });
      } else if (a.cleared_at !== null && existing && existing.cleared_at === null) {
        alerts.push({
          title: `Alarm Cleared: ${a.code}`,
          description: a.message,
          level: 'ok',
          fields: [
            { name: 'Greenhouse', value: `${edge.name} (${edge.id})` },
          ],
        });
      }
    }
  }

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

  return jsonResponse({ accepted: batch.events.map((e) => e.payload.event_id) });
}
