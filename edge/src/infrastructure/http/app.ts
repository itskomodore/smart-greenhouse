import { registerGardenRoutes } from '../../modules/plants/routes/garden.routes.js';
import { gardenResponse, type GardenRepository } from '../../modules/plants/repositories/garden.repository.js';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { plantProfileResponseSchema, plantOptionsResponseSchema, plantSuggestionResponseSchema } from '../../contracts/plant.js';
import { registerPlantRoutes } from '../../modules/plants/routes/plant.routes.js';
import type { PlantRepository } from '../../modules/plants/repositories/plant.repository.js';
import { adviceSchema, calibrationResponseSchema, errorResponseSchema, eventsResponseSchema, latestSchema, okResponseSchema, pumpResponseSchema, readingsResponseSchema, settingsResponseSchema, statusSchema, userResponseSchema, usersResponseSchema } from '../../contracts/runtime-http.js';
import { createLogger, type Logger } from '../logger.js';
import {
  SETTINGS_DEFAULTS,
  type Alarm,
  type BusEvents,
  type Command,
  type PumpState,
  type Reading,
  type Settings,
  type SseEvent,
} from '../../types.js';
import { createAuth } from '../../modules/accounts/controllers/account.controller.js';
import { registerReadingsRoutes } from '../../modules/sensors/routes/sensor.routes.js';
import { registerSettingsRoutes } from '../../modules/settings/routes/settings.routes.js';
import { registerPumpRoute } from '../../modules/irrigation/routes/pump.routes.js';
import { registerEventRoutes } from '../../modules/irrigation/routes/irrigation-events.routes.js';
import { registerAdviceRoute } from '../../modules/weather/routes/weather.routes.js';
import { mergeLastSeen } from '../../modules/sensors/services/reading-state.js';
import { registerDashboard } from './dashboard.js';
export { cacheControlFor } from './dashboard.js';
import type { AuthStore } from '../../modules/accounts/repositories/account.repository.js';
import { LruMap } from '../lru-map.js';
import { TokenBucket } from './rate-limit.js';
import { errorBody } from './errors.js';
import { commandSchema } from '../../contracts/runtime-telemetry.js';
import { errorMessage, tryWithin } from '../deadline.js';
import type { ApiBus, ApiController, ApiRepo } from '../ports.js';
import { createSseHub, type SseHub } from './sse.js';
import { MAX_TRACKED_NODES } from '../../contracts/sensor-http.validation.js';

import type { NetworkInfo } from '../network.js';
import type { IrrigationAdvice } from '../../modules/weather/services/weather-advice.service.js';

export interface ApiOptions {
  gardenStore?: GardenRepository;
  plantStore?: PlantRepository;
  openrouterApiKey?: string;
  openrouterModel?: string;
  weatherForecast?: () => unknown;
  onPlantSettings?: (settings: Settings) => void;
  /** Network addresses shown on the dashboard (Thread/OTBR + LAN). Optional; omitted in tests. */
  trends?: (node: string, hours: number, end: number) => unknown;
  syncHealth?: () => { enabled: boolean; failed: boolean; last_ack: string | null; pending: number };
  network?: () => NetworkInfo;
  irrigationAdvice?: () => IrrigationAdvice;
  repo: ApiRepo;
  controller: ApiController;
  bus: ApiBus;
  authStore: AuthStore;
  publicOrigin: string;
  allowedOrigins?: readonly string[];
  /** Dashboard build directory (DASHBOARD_DIR). A missing directory is allowed. */
  dashboardDir: string;
  log?: Logger;
  /** Epoch-ms clock; injectable for tests. */
  now?: () => number;
  /** Epoch ms of process start (uptime_s). Defaults to construction time. */
  startedAt?: number;
  /** SSE heartbeat period. Default 15 s. */
  heartbeatMs?: number;
  /** Max concurrent SSE clients. Default 20. */
  maxStreamClients?: number;
  /** Bound on the controller call inside POST /api/pump. Default 1200 ms (settings read adds <= 300 ms; contract: 2 s). */
  pumpDeadlineMs?: number;
  /** Bound on the settings read inside POST /api/pump. Default 300 ms. */
  pumpSettingsMs?: number;
  /** Bound on other DB reads on the HTTP path. Default 1500 ms. */
  dbReadMs?: number;
}

export interface Api {
  readonly app: FastifyInstance;
  streamClients(): number;
  /** Stops accepting HTTP, ends SSE streams, releases bus subscriptions. Idempotent. */
  close(): Promise<void>;
}

/** Last-known values answered when a DB read is slow or fails. */
interface Tracker {
  pumpState: PumpState;
  pumpSince: string | null;
  lastCommand: Command | null;
  lastReading: Reading | null;
  nodeSeen: LruMap<string>;
  alarms: Alarm[];
  settings: Settings | null;
}

const SSE_HEARTBEAT_MS = 15_000;
const SSE_MAX_CLIENTS = 20;

export async function createApi(opts: ApiOptions): Promise<Api> {
  const log = opts.log ?? createLogger('api');
  const now = opts.now ?? Date.now;
  const startedAt = opts.startedAt ?? now();
  const repo = opts.repo;
  const controller = opts.controller;
  const bus = opts.bus;
  const pumpDeadlineMs = opts.pumpDeadlineMs ?? 1200;
  const pumpSettingsMs = opts.pumpSettingsMs ?? 300;
  const dbReadMs = opts.dbReadMs ?? 1500;
  const maxStreamClients = opts.maxStreamClients ?? SSE_MAX_CLIENTS;
  /** Start requests: 5 burst, one token back every 2 s (5 per 10 s). `off` is never limited. */
  const startLimiter = new TokenBucket(5, 2000, now);

  const tracker: Tracker = {
    pumpState: 'unknown',
    pumpSince: null,
    lastCommand: null,
    lastReading: null,
    nodeSeen: new LruMap<string>(MAX_TRACKED_NODES),
    alarms: [],
    settings: null,
  };

  // ───── bus-fed state ─────

  const onReading = (r: BusEvents['reading']): void => {
    if (tracker.lastReading === null || Date.parse(r.ts) >= Date.parse(tracker.lastReading.ts)) {
      tracker.lastReading = r;
    }
    const prev = tracker.nodeSeen.get(r.node_id);
    if (prev === undefined || Date.parse(r.ts) > Date.parse(prev)) tracker.nodeSeen.set(r.node_id, r.ts);
  };
  const onPump = (p: BusEvents['pump']): void => {
    observePump(p.state);
    if (p.command) tracker.lastCommand = { ...p.command };
  };
  const onSettings = (s: BusEvents['settings']): void => {
    tracker.settings = s;
  };
  const onAlarms = (a: BusEvents['alarms']): void => {
    tracker.alarms = a;
  };
  bus.on('reading', onReading);
  bus.on('pump', onPump);
  bus.on('settings', onSettings);
  bus.on('alarms', onAlarms);
  let unsubscribed = false;

  function observePump(state: PumpState): void {
    if (state !== tracker.pumpState) {
      tracker.pumpState = state;
      tracker.pumpSince = new Date(now()).toISOString();
    }
  }

  function pumpPayload(): { state: PumpState; command?: Command } {
    observePump(controller.pumpState);
    const command = controller.pendingManual ?? tracker.lastCommand;
    return command ? { state: tracker.pumpState, command } : { state: tracker.pumpState };
  }

  async function currentAlarms(): Promise<Alarm[]> {
    const r = await tryWithin(repo.activeAlarms(), dbReadMs);
    if (r.ok) {
      tracker.alarms = r.value;
      return r.value;
    }
    log.warn({ err: errorMessage(r.error) }, 'alarm read failed; serving last known set');
    return tracker.alarms;
  }

  /** Settings for read paths: DB value when fast enough, otherwise the last known value. */
  async function settingsOrLastKnown(timeoutMs: number): Promise<Settings> {
    const r = await tryWithin(repo.getSettings(), timeoutMs);
    if (r.ok) {
      tracker.settings = r.value;
      return r.value;
    }
    return tracker.settings ?? SETTINGS_DEFAULTS;
  }

  function ageSeconds(ts: string): number {
    return Math.max(0, Math.floor((now() - Date.parse(ts)) / 1000));
  }

  function dailyRuntimeSeconds(): number {
    const run = controller.activeRun;
    const running =
      controller.pumpState === 'on' && run && run.ackedAt !== null
        ? Math.max(0, Math.floor((now() - run.ackedAt) / 1000))
        : 0;
    return controller.dailyRuntimeSeconds + running;
  }

  // ───── SSE ─────

  const sse: SseHub = createSseHub({
    bus,
    snapshot: async (): Promise<SseEvent[]> => {
      const alarms = await currentAlarms();
      return [
        { type: 'pump', data: pumpPayload() },
        { type: 'alarms', data: alarms },
      ];
    },
    maxClients: maxStreamClients,
    heartbeatMs: opts.heartbeatMs ?? SSE_HEARTBEAT_MS,
    log: log.child({ part: 'stream' }),
  });

  // ───── app ─────

  const app: FastifyInstance = Fastify({
    loggerInstance: log as FastifyBaseLogger,
    bodyLimit: 4096,
    trustProxy: (opts.publicOrigin.startsWith('https:') || (opts.allowedOrigins ?? []).some((o) => o.startsWith('https:'))) ? ['127.0.0.1', '::1'] : false,
  });
  const auth = createAuth({
    store: opts.authStore,
    publicOrigin: opts.publicOrigin,
    allowedOrigins: opts.allowedOrigins,
    log: log.child({ part: 'auth' }),
    now,
    disconnect: (match) => sse.disconnect(match),
  });
  const requireViewer = auth.protect('viewer');
  const requireOperator = auth.protect('operator', { write: true });
  const requireAdmin = auth.protect('admin', { write: true });

  const responseContracts: Record<string, z.ZodTypeAny> = {
    'GET /healthz': okResponseSchema,
    'GET /api/auth/session': userResponseSchema,
    'POST /api/auth/login': userResponseSchema,
    'POST /api/auth/logout': okResponseSchema,
    'POST /api/auth/password': okResponseSchema,
    'GET /api/users': usersResponseSchema,
    'POST /api/users': userResponseSchema,
    'PATCH /api/users/:id': userResponseSchema,
    'POST /api/users/:id/password': userResponseSchema,
    'GET /api/latest': latestSchema,
    'GET /api/readings': readingsResponseSchema,
    'GET /api/events': eventsResponseSchema,
    'GET /api/irrigation/advice': adviceSchema,
    'GET /api/status': statusSchema,
    'GET /api/settings': settingsResponseSchema,
    'PUT /api/settings': settingsResponseSchema,
    'POST /api/pump': pumpResponseSchema,
    'GET /api/commands/:id': commandSchema,
    'POST /api/calibrate/:which': calibrationResponseSchema,
    'GET /api/garden': gardenResponse,
    'POST /api/garden': okResponseSchema,
    'PUT /api/garden/:id': okResponseSchema,
    'DELETE /api/garden/:id': okResponseSchema,
    'GET /api/plant-profile': plantProfileResponseSchema,
    'PUT /api/plant-profile': plantProfileResponseSchema,
    'GET /api/plant-profile/config-options': plantOptionsResponseSchema,
    'POST /api/plant-profile/config-suggestion': plantSuggestionResponseSchema,
  };
  app.addHook('preSerialization', async (req, reply, payload) => {
    const schema = reply.statusCode >= 400 && req.url.startsWith('/api/')
      ? errorResponseSchema
      : responseContracts[`${req.method} ${req.routeOptions.url}`];
    if (schema && !schema.safeParse(payload).success) {
      log.error({ route: req.routeOptions.url }, 'response contract validation failed');
      throw new Error('response contract validation failed');
    }
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    const e = err as { statusCode?: number; message?: string };
    const status = typeof e.statusCode === 'number' && e.statusCode >= 400 ? e.statusCode : 500;
    if (status >= 500) {
      log.error({ status, route: req.routeOptions.url }, 'request failed');
      return reply.code(500).send(errorBody('internal_error', 'internal error'));
    }
    const code =
      status === 413
        ? 'payload_too_large'
        : status === 415
          ? 'unsupported_media_type'
          : status === 404
            ? 'not_found'
            : 'bad_request';
    const sensitive = req.url.startsWith('/api/auth/') || req.url.startsWith('/api/users');
    return reply.code(status).send(errorBody(code, sensitive ? 'invalid account request' : e.message ?? 'bad request'));
  });

  await registerDashboard(app, opts.dashboardDir, log);

  // ───── health (no auth) ─────

  app.get('/healthz', async () => ({ ok: true }));
  auth.register(app);

  // ───── read endpoints ─────

  registerReadingsRoutes({ app, requireViewer, repo, tracker, dbReadMs, now, ageSeconds, log });
  registerEventRoutes(app, requireViewer, repo, log);
  registerAdviceRoute(app, requireViewer, opts.irrigationAdvice);

  if (opts.trends) {
    const read = opts.trends;
    app.get<{ Querystring: { node?: string; hours?: string } }>('/api/trends', { onRequest: requireViewer }, async (req, reply) => {
      const { node, hours } = req.query;
      if (typeof node !== 'string' || !node || node.length > 128 || !hours || !['6','24','168'].includes(hours))
        return reply.code(400).send(errorBody('validation_error', 'Invalid node or time window'));
      return read(node, Number(hours), now());
    });
  }
  if (opts.syncHealth) {
    const read = opts.syncHealth;
    app.get('/api/sync-health', { onRequest: requireViewer }, async () => read());
  }

  app.get('/api/status', { onRequest: requireViewer }, async () => {
    const [settings, alarms, dbNodes] = await Promise.all([
      settingsOrLastKnown(dbReadMs),
      currentAlarms(),
      tryWithin(repo.nodeLastSeen(), dbReadMs),
    ]);
    const seen = mergeLastSeen(dbNodes.ok ? dbNodes.value : {}, tracker.nodeSeen.entries());
    const nodes: Record<string, { last_seen: string; age_s: number; stale: boolean }> = {};
    for (const [id, ts] of Object.entries(seen)) {
      const age_s = ageSeconds(ts);
      nodes[id] = { last_seen: ts, age_s, stale: age_s > settings.stale_timeout_s };
    }
    const pump = pumpPayload();
    return {
      now: new Date(now()).toISOString(),
      uptime_s: Math.floor((now() - startedAt) / 1000),
      pump: {
        state: pump.state,
        since: tracker.pumpSince,
        command: pump.command ?? null,
      },
      nodes,
      alarms,
      db: repo.dbUp(),
      auto_enabled: settings.auto_enabled,
      daily_runtime_s: dailyRuntimeSeconds(),
      network: opts.network ? opts.network() : null,
    };
  });

  // ───── SSE ─────

  app.get('/api/stream', { onRequest: requireViewer }, async (req, reply) => {
    if (!sse.hasCapacity()) {
      return reply
        .code(503)
        .send(errorBody('too_many_clients', `at most ${maxStreamClients} stream clients`));
    }
    const { user, tokenHash, expiresAt } = auth.session(req);
    reply.hijack();
    sse.attach(reply.raw, {
      userId: user.id,
      tokenHash,
      expiresInMs: Math.max(0, expiresAt - now()),
      expired: () => now() >= expiresAt,
      revalidate: async () => {
        const current = await auth.activeSession(tokenHash);
        return current !== null && !current.user.must_change_password;
      },
    });
    return undefined;
  });

  // ───── write endpoints ─────

  registerPumpRoute({ app, auth, requireOperator, repo, controller, bus, startLimiter,
    settingsOrLastKnown, pumpSettingsMs, pumpDeadlineMs, log });
  app.get<{ Params: { id: string } }>('/api/commands/:id', { onRequest: requireViewer }, async (req, reply) => {
    const attempt = await tryWithin(repo.getCommand(req.params.id), dbReadMs);
    if (!attempt.ok) return reply.code(503).send(errorBody('db_unavailable', 'Command status unavailable'));
    if (!attempt.value) return reply.code(404).send(errorBody('not_found', 'Unknown command'));
    return commandSchema.parse(attempt.value);
  });

  registerSettingsRoutes({ app, requireViewer, requireAdmin, repo, tracker, bus, dbReadMs, now, log });
  if (opts.gardenStore) registerGardenRoutes(app, requireViewer, requireAdmin, opts.gardenStore);
  if (opts.plantStore) registerPlantRoutes(app, requireViewer, requireAdmin, {
    store: opts.plantStore, repo, bus, apiKey: opts.openrouterApiKey, model: opts.openrouterModel ?? 'google/gemma-4-26b-a4b-it:free',
    advice: opts.irrigationAdvice, forecast: opts.weatherForecast, onSettings: opts.onPlantSettings, log, now,
  });

  let closed = false;
  return {
    app,
    streamClients: () => sse.size(),
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      sse.close();
      if (!unsubscribed) {
        unsubscribed = true;
        bus.off('reading', onReading);
        bus.off('pump', onPump);
        bus.off('settings', onSettings);
        bus.off('alarms', onAlarms);
      }
      await app.close();
    },
  };
}
