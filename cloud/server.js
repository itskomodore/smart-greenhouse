import Fastify from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { openCloud } from './database.js';

const uid = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const secret = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);
const timestamp = z
  .string()
  .datetime()
  .transform((value) => new Date(value).toISOString());
const percent = z.number().min(0).max(100);
const adc = z.number().int().min(0).max(4095).nullable();
const reading = z
  .object({
    node_id: z.string().min(1).max(64),
    ts: timestamp,
    t: z.number().finite().nullable(),
    rh: percent.nullable(),
    soil_pct: percent.nullable(),
    light_pct: percent.nullable(),
    soil_raw: adc,
    light_raw: adc,
  })
  .refine(
    (r) =>
      (r.t === null) === (r.rh === null) &&
      (r.soil_pct === null) === (r.light_pct === null) &&
      (r.soil_raw === null) === (r.soil_pct === null) &&
      (r.light_raw === null) === (r.light_pct === null) &&
      (r.soil_pct !== null || r.t !== null),
  );
const irrigation = z.object({
  id: z.number().int().positive(),
  ts_start: timestamp,
  ts_end: timestamp.nullable(),
  trigger: z.enum(['manual', 'auto']),
  result: z.enum(['running', 'completed', 'failed', 'stopped', 'aborted']),
  reason: z.string().max(2048),
});
const alarm = z.object({
  code: z.string().max(80),
  message: z.string().max(2048),
  since: timestamp,
  severity: z.enum(['warn', 'critical']),
});
const event = (kind, schema) =>
  z.object({
    kind: z.literal(kind),
    payload: z.object({ event_id: z.string().uuid(), data: schema }),
  });
const batch = z.object({
  edge_id: uid,
  status: z.object({
    pump: z.enum(['unknown', 'on', 'off']),
    db: z.boolean(),
    auto: z.boolean(),
    low: percent,
    high: percent,
    stale_s: z.number().positive(),
    alarms: z.array(alarm).max(64),
  }),
  events: z
    .array(
      z.discriminatedUnion('kind', [
        event('v1.reading', reading),
        event('v1.irrigation', irrigation),
        event('v1.alarm', alarm.extend({ cleared_at: timestamp.nullable() })),
      ]),
    )
    .max(100),
});
const query = z.object({
  edge: uid,
  node: z.string().max(64).optional(),
  hours: z.enum(['6', '24', '168']).default('24'),
});

function same(value, expected) {
  if (!expected || typeof value !== 'string') return false;
  const a = Buffer.from(value),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createCloud({ path, keys, viewer, secure = true }) {
  if (
    !secret.safeParse(viewer).success ||
    !z.record(uid, secret).safeParse(keys).success ||
    !Object.keys(keys).length ||
    new Set([viewer, ...Object.values(keys)]).size !== Object.keys(keys).length + 1
  ) {
    throw new Error(
      'Provide unique CLOUD_EDGE_KEYS and CLOUD_VIEWER_KEY with 32-128 URL-safe characters each',
    );
  }
  const store = openCloud(path);
  const app = Fastify({ bodyLimit: 512 * 1024 });
  app.addHook('onClose', async () => store.close());
  app.addHook('onRequest', async (_, reply) => {
    reply.headers({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy':
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
  });
  for (const [route, file, type] of [
    ['/', 'index.html', 'text/html'],
    ['/app.js', 'app.js', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
  ]) {
    const bytes = readFileSync(new URL('./public/' + file, import.meta.url));
    app.get(route, async (_, reply) => reply.type(type + '; charset=utf-8').send(bytes));
  }
  app.get('/healthz', async () => ({ ok: true }));
  const denied = (reply) => reply.code(401).send({ error: 'Unauthorized' });
  app.post('/api/ingest', async (req, reply) => {
    const id = req.body?.edge_id;
    if (
      typeof id !== 'string' ||
      !Object.hasOwn(keys, id) ||
      !same(req.headers.authorization, 'Bearer ' + keys[id])
    )
      return denied(reply);
    const parsed = batch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid batch' });
    return store.ingest(parsed.data);
  });

  const sessions = new Map();
  const cookie = secure ? '__Host-sprout_cloud' : 'sprout_cloud_dev';
  function setCookie(reply, value, ttl) {
    reply.header(
      'Set-Cookie',
      cookie +
        '=' +
        value +
        '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
        ttl +
        (secure ? '; Secure' : ''),
    );
  }
  const sessionId = (req) =>
    req.headers.cookie
      ?.split(/; */)
      .find((s) => s.startsWith(cookie + '='))
      ?.slice(cookie.length + 1);
  async function authorize(req, reply) {
    if (!(sessions.get(sessionId(req)) > Date.now())) return denied(reply);
  }
  app.post('/api/login', { bodyLimit: 1024 }, async (req, reply) => {
    if (!same(req.body?.key, viewer)) return denied(reply);
    for (const [id, expiry] of sessions) if (expiry <= Date.now()) sessions.delete(id);
    if (sessions.size >= 256) sessions.delete(sessions.keys().next().value);
    const id = randomBytes(32).toString('hex');
    sessions.set(id, Date.now() + 28800000);
    setCookie(reply, id, 28800);
    return { ok: true };
  });
  app.post('/api/logout', async (req, reply) => {
    sessions.delete(sessionId(req));
    setCookie(reply, '', 0);
    return { ok: true };
  });
  app.get('/api/edges', { onRequest: authorize }, async () => ({
    edges: store.overview(),
    now: Date.now(),
  }));
  app.get('/api/analytics', { onRequest: authorize }, async (req, reply) => {
    const period = query.shape.hours.safeParse(req.query.hours);
    if (!period.success) return reply.code(400).send({ error: 'Invalid range' });
    return { sites: store.analytics(Number(period.data)) };
  });
  app.get('/api/history', { onRequest: authorize }, async (req, reply) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid range' });
    const { edge, node, hours } = parsed.data;
    return store.detail(edge, node, Number(hours));
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const env = process.env;
  let keys;
  try {
    keys = JSON.parse(env.CLOUD_EDGE_KEYS || '{}');
  } catch {
    throw new Error('CLOUD_EDGE_KEYS must be a JSON object');
  }
  const app = createCloud({
    path: env.CLOUD_DB_PATH || 'data/cloud.sqlite',
    keys,
    viewer: env.CLOUD_VIEWER_KEY,
    secure: env.NODE_ENV !== 'development',
  });
  const address = await app.listen({ host: '127.0.0.1', port: Number(env.CLOUD_PORT || 19090) });
  console.log('Sprout Cloud listening at ' + address);
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => app.close());
}
