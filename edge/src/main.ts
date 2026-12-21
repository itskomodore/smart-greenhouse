/**
 * Edge entry point. Boot order:
 *   .env → config → signal handlers → SQLite → migrations (bounded, retried in background) →
 *   buffered repo → HTTP API → controller (bounded start) → CoAP ingest →
 *   retention job + outbox pump + DB probe timers.
 * Shutdown (SIGTERM/SIGINT, also during boot): stop accepting → controller stop → pump OFF (best
 * effort, bounded) → CoAP close → timers off → database close → exit. Unhandled rejections are logged
 * and never exit the process.
 */
import { trends } from './infrastructure/database/trends.js';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createApi, type Api } from './infrastructure/http/app.js';
import { getNetworkInfo } from './infrastructure/network.js';
import { errorMessage, tryWithin } from './infrastructure/deadline.js';
import type { ApiRepo } from './infrastructure/ports.js';
import { createShutdown, pumpOffBestEffort } from './lifecycle/shutdown.js';
import { createCoapActuatorAdapter } from './integrations/actuator/adapter.js';
import { bus } from './infrastructure/event-bus.js';
import { createCloudGateway } from './integrations/cloud/gateway.js';
import { pumpOutbox } from './integrations/cloud/outbox.js';
import { ConfigError, bootSettingsDefaults, loadConfig, loadDotEnv } from './config/index.js';
import { Controller } from './modules/irrigation/services/irrigation.service.js';
import { createCoapIngestServer, type CoapIngestServer } from './modules/sensors/routes/sensor-coap.routes.js';
import { BufferedRepo } from './infrastructure/database/buffered-repo.js';
import { createAuthStore } from './modules/accounts/repositories/account.repository.js';
import { migrateSqlite, openSqlite } from './infrastructure/database/sqlite.js';
import { SqliteRepo } from './infrastructure/database/sqlite-repo.js';
import { startRetentionJob, type RetentionJob } from './infrastructure/database/retention.js';
import { createWeatherArchive } from './modules/weather/repositories/weather.repository.js';
import { createLogger, type Logger } from './infrastructure/logger.js';
import { RainAdvisor } from './modules/weather/services/weather-advice.service.js';
import { createArchiveQueue } from './modules/weather/services/archive-queue.js';
import { startForecastJob, type ForecastSnapshot } from './modules/weather/services/forecast.service.js';
import { createGardenRepository } from './modules/plants/repositories/garden.repository.js';
import { createPlantRepository } from './modules/plants/repositories/plant.repository.js';

type Config = ReturnType<typeof loadConfig>;

const MIGRATE_RETRY_MS = 10_000;
const CONTROLLER_START_DEADLINE_MS = 30_000;
const DB_PROBE_MS = 5_000;
const OUTBOX_PUMP_MS = 15_000;
const PUMP_OFF_SEND_MS = 1_500;
const PUMP_OFF_WAIT_MS = 3_000;
const CLOSE_STEP_MS = 5_000;
const SHUTDOWN_HARD_LIMIT_MS = 20_000;
const WEATHER_ARCHIVE_RETENTION_DAYS = 90;
const WEATHER_ARCHIVE_PURGE_MS = 6 * 60 * 60 * 1_000;

async function main(): Promise<void> {
  let envError: unknown = null;
  try {
    loadDotEnv();
  } catch (err) {
    envError = err;
  }
  const log = createLogger('main');
  if (envError !== null) {
    log.fatal({ err: errorMessage(envError) }, 'could not load .env');
    process.exit(1);
  }

  process.on('unhandledRejection', (reason: unknown) => {
    log.error({ err: errorMessage(reason) }, 'unhandled promise rejection (process kept alive)');
  });
  process.on('uncaughtException', (err: Error) => {
    log.fatal({ err: err.message, stack: err.stack }, 'uncaught exception; exiting');
    process.exit(1);
  });

  let cfg: Config;
  try {
    cfg = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) log.fatal({ issues: err.issues }, 'invalid configuration');
    else log.fatal({ err: errorMessage(err) }, 'invalid configuration');
    process.exit(1);
  }

  // ───── handles shutdown releases (each may still be null if boot has not got that far) ─────
  const db = openSqlite(cfg.DB_PATH);
  const weatherLog = createLogger('weather');
  const weatherArchive = cfg.WEATHER_MODE === 'disabled' ? null : createWeatherArchive(db);
  const weatherQueue = createArchiveQueue(weatherLog);
  const rainAdvisor = cfg.WEATHER_MODE === 'disabled' ? undefined : new RainAdvisor(cfg.WEATHER_MODE, (advice) => {
    if (!weatherArchive) return;
    const eventId = randomUUID();
    weatherQueue.enqueue(() => weatherArchive.saveDecision(advice, eventId));
  });
  let forecastJob: ReturnType<typeof startForecastJob> | undefined;
  let latestForecast: ForecastSnapshot | null = null;
  let controller: Controller | null = null;
  let api: Api | null = null;
  let coap: CoapIngestServer | null = null;
  let retention: RetentionJob | null = null;
  let migrateRetry: NodeJS.Timeout | null = null;
  const timers: NodeJS.Timeout[] = [];
  let shuttingDown = false;

  const shutdown = createShutdown({
    log,
    exit: (code) => process.exit(code),
    stepMs: CLOSE_STEP_MS,
    hardLimitMs: SHUTDOWN_HARD_LIMIT_MS,
    steps: {
      stopBackground: () => {
        if (migrateRetry) clearInterval(migrateRetry);
        for (const t of timers) clearInterval(t);
        retention?.stop();
        forecastJob?.stop();
        weatherQueue.stop();
      },
      closeHttp: async () => {
        if (api) await api.close();
      },
      stopControl: () => controller?.stop(),
      pumpOff: async () => {
        if (controller) await pumpOffBestEffort(controller, bus, log.child({ part: 'shutdown' }), {
          sendMs: PUMP_OFF_SEND_MS,
          confirmMs: PUMP_OFF_WAIT_MS,
        });
      },
      closeIngest: async () => {
        if (coap) await coap.close();
      },
      closePool: async () => db.close(),
    },
  });
  const onSignal = (signal: string): void => {
    shuttingDown = true; // boot checks this flag after each await and stops starting components
    void shutdown(signal);
  };
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));

  // ───── repo stack ─────
  const settingsDefaults = bootSettingsDefaults(cfg);
  const authStore = createAuthStore(db);
  const syncHealth = { enabled: cfg.CLOUD_ENABLED, failed: false, last_ack: null as string | null };
  const local = new SqliteRepo(db, { settingsDefaults, sync: cfg.CLOUD_ENABLED });
  const buffered = new BufferedRepo(local, {
    maxBuffer: cfg.DB_BUFFER_MAX,
    bus,
    log: createLogger('db.buffered'),
    settingsFallback: settingsDefaults,
  });

  const migrateOnce = (): boolean => {
    try {
      const applied = migrateSqlite(db);
      log.info({ applied: applied.length }, 'SQLite schema ready');
      return true;
    } catch (err) {
      log.error({ err: errorMessage(err) }, 'SQLite migration failed');
      return false;
    }
  };
  if (!migrateOnce()) {
    log.warn('schema not confirmed at boot; continuing with readings buffer and retrying migrations');
    migrateRetry = setInterval(() => {
      if (migrateOnce() && migrateRetry) {
        clearInterval(migrateRetry);
        migrateRetry = null;
      }
    }, MIGRATE_RETRY_MS);
    migrateRetry.unref();
  }

  // ───── HTTP API (listens before the controller start so status is visible during boot) ─────
  const apiRepo: ApiRepo = {
    latestReading: (node_id) => buffered.latestReading(node_id),
    readings: (q) => buffered.readings(q),
    nodeLastSeen: () => buffered.nodeLastSeen(),
    getSettings: () => buffered.getSettings(),
    putSettings: (patch) => buffered.putSettings(patch),
    recentEvents: (limit) => buffered.recentEvents(limit),
    activeAlarms: () => buffered.activeAlarms(),
    getCommand: (id) => buffered.getCommand(id),
    dbUp: () => buffered.status().up,
  };
  controller = new Controller({
    repo: buffered,
    adapter: createCoapActuatorAdapter({
      host: cfg.ACTUATOR_HOST,
      port: cfg.ACTUATOR_PORT,
      timeoutMs: cfg.ACTUATOR_TIMEOUT_MS,
    }),
    bus,
    tickMs: cfg.RULES_TICK_MS,
    log: createLogger('controller'),
    rainAdvisor,
  });

  try {
    api = await createApi({
      trends: (node, hours, end) => trends(db, node, hours, end),
      syncHealth: () => {
        const row = db.prepare("SELECT count(*) AS n FROM outbox WHERE sent_at IS NULL AND kind IN ('v1.reading','v1.irrigation','v1.alarm')").get();
        return { ...syncHealth, pending: Number(row?.n) };
      },
      gardenStore: createGardenRepository(db),
      plantStore: createPlantRepository(db, bootSettingsDefaults(cfg)),
      openrouterApiKey: cfg.OPENROUTER_API_KEY,
      openrouterModel: cfg.OPENROUTER_MODEL,
      weatherForecast: () => latestForecast,
      onPlantSettings: (settings) => buffered.rememberSettings(settings),
      repo: apiRepo,
      controller,
      bus,
      authStore,
      publicOrigin: cfg.PUBLIC_ORIGIN,
      allowedOrigins: cfg.ALLOWED_ORIGINS,
      dashboardDir: resolve(process.cwd(), cfg.DASHBOARD_DIR),
      network: () => getNetworkInfo(cfg.COAP_PORT, cfg.THREAD_IFACE),
      irrigationAdvice: rainAdvisor ? () => rainAdvisor.read(Date.now()) : undefined,
      log: createLogger('api'),
    });
    await api.app.listen({ host: cfg.HTTP_HOST, port: cfg.HTTP_PORT });
    log.info({ host: cfg.HTTP_HOST, port: cfg.HTTP_PORT }, 'http api listening');
  } catch (err) {
    log.fatal({ err: errorMessage(err) }, 'http api failed to start');
    process.exit(1);
  }
  if (shuttingDown) return;

  // ───── sensor ingest ─────
  try {
    coap = createCoapIngestServer({
      repo: buffered,
      getSettings: () => buffered.getSettings(),
      bus,
      log: createLogger('coap'),
    });
    await coap.listen(cfg.COAP_PORT, cfg.COAP_HOST);
  } catch (err) {
    log.fatal({ err: errorMessage(err) }, 'coap ingest failed to bind');
    process.exit(1);
  }
  if (shuttingDown) return;

  // ───── control: bounded start, then the tick timer ─────
  // Sensor ingest is already listening, so boot-time readings are stored. The controller only
  // subscribes in start(): it keeps latest=null until a live reading, so it cannot act on stale data.
  // Each DB call inside start() has its own deadline, so this completes even with a dead DB.
  // The outer deadline only bounds how long boot waits; start() keeps going and arms the timer.
  const started = await tryWithin(controller.start({ autoTick: true }), CONTROLLER_START_DEADLINE_MS);
  if (started.ok) log.info({ tick_ms: cfg.RULES_TICK_MS }, 'controller running');
  else log.error({ err: errorMessage(started.error) }, 'controller start did not complete cleanly');
  if (shuttingDown) return;

  // ───── background jobs ─────
  retention = startRetentionJob({ repo: buffered, log: createLogger('db.retention') });
  let pruningSessions = false;
  const purgeSessions = async (): Promise<void> => {
    if (pruningSessions) return;
    pruningSessions = true;
    try {
      await authStore.purgeExpiredSessions();
    } catch {
      log.warn('expired session cleanup failed');
    } finally {
      pruningSessions = false;
    }
  };
  void purgeSessions();
  timers.push(setInterval(() => void purgeSessions(), 60 * 60_000));
  if (rainAdvisor && weatherArchive && cfg.WEATHER_LATITUDE !== undefined && cfg.WEATHER_LONGITUDE !== undefined) {
    forecastJob = startForecastJob({
      latitude: cfg.WEATHER_LATITUDE,
      longitude: cfg.WEATHER_LONGITUDE,
      log: weatherLog,
      onSnapshot: (snapshot) => {
        latestForecast = snapshot;
        rainAdvisor.setForecast(snapshot);
        weatherQueue.enqueue(() => weatherArchive.saveForecast(snapshot));
      },
    });
    const purgeWeather = (): void => weatherQueue.enqueue(
      () => weatherArchive.purgeOlderThan(WEATHER_ARCHIVE_RETENTION_DAYS),
    );
    purgeWeather();
    timers.push(setInterval(purgeWeather, WEATHER_ARCHIVE_PURGE_MS));
  }

  if (cfg.CLOUD_ENABLED) {
    const gateway = createCloudGateway(cfg, async () => {
      const s = await buffered.getSettings();
      return {
        pump: controller?.pumpState ?? 'unknown', db: buffered.status().up,
        alarms: await buffered.activeAlarms(), low: s.low_threshold, high: s.high_threshold,
        stale_s: s.stale_timeout_s, auto: s.auto_enabled,
      };
    });
    let syncing = false;
    const sync = async () => {
      if (syncing || shuttingDown) return;
      syncing = true;
      try {
        const expired = local.pruneCloudQueue();
        if (expired) log.warn({ count: expired }, 'expired unsynced telemetry after 30 days');
        await pumpOutbox({ repo: buffered, gateway: {
          async push(rows) {
            const result = await gateway.push(rows);
            syncHealth.failed = rows.length !== result.sentIds.length;
            if (!syncHealth.failed) syncHealth.last_ack = new Date().toISOString();
            return result;
          },
        }, log });
      } catch (err) {
        syncHealth.failed = true;
        log.warn({ err: errorMessage(err) }, 'cloud sync failed, retrying next interval');
      } finally {
        syncing = false;
      }
    };
    void sync();
    timers.push(setInterval(sync, OUTBOX_PUMP_MS));
  }
  // Probe while the DB is down: recover() flushes the in-memory ring; it is a no-op when healthy.
  timers.push(
    setInterval(() => {
      buffered.recover().catch((err: unknown) => log.error({ err: errorMessage(err) }, 'db probe failed'));
    }, DB_PROBE_MS),
  );
  for (const t of timers) t.unref();

  log.info({ coap_port: cfg.COAP_PORT, http_port: cfg.HTTP_PORT }, 'edge running');
}

main().catch((err: unknown) => {
  createLogger('main').fatal({ err: errorMessage(err) }, 'startup failed');
  process.exit(1);
});
