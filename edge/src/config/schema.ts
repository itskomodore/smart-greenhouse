import { z } from 'zod';

/**
 * Static process config (env / .env). Runtime-tunable values live in DB `settings`
 * (see types.ts SETTINGS_DEFAULTS); this file only supplies BOOT defaults + wiring.
 * Supervisor-owned contract. Loader (loadConfig, src/config/index.ts) is owned by db-agent.
 */
const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
const coordinate = (min: number, max: number) =>
  z.string().trim().min(1).pipe(z.coerce.number().finite().min(min).max(max)).optional();
const LOOPBACK = ['127.0.0.1', 'localhost', '::1', '[::1]'];

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),

  // HTTP / dashboard. Caddy serves LAN HTTPS and forwards to this loopback listener.
  HTTP_HOST: z.string().default('127.0.0.1'),
  HTTP_PORT: z.coerce.number().int().default(8080),
  PUBLIC_ORIGIN: z.string().default('http://localhost:8080'),
  ALLOWED_ORIGINS: z.string().default('').transform((raw) => raw.split(',').map((s) => s.trim()).filter(Boolean)),
  DASHBOARD_DIR: z.string().default('dist/dashboard')
    .transform((dir) => dir === '../dashboard/dist' ? 'dist/dashboard' : dir),

  // CoAP server (sensor ingest)
  COAP_HOST: z.string().default('::'),
  COAP_PORT: z.coerce.number().int().default(5683),
  // OpenThread border router interface; its addresses are shown on the dashboard as the sensor target.
  THREAD_IFACE: z.string().default('wpan0'),

  // Actuator
  ACTUATOR_HOST: z.string().default('127.0.0.1'),
  ACTUATOR_PORT: z.coerce.number().int().default(5684),
  ACTUATOR_TIMEOUT_MS: z.coerce.number().int().default(3000),

  // Relative database paths resolve from the edge working directory.
  DB_PATH: z.string().trim().min(1).default('greenhouse.sqlite'),
  DB_BUFFER_MAX: z.coerce.number().int().default(5000), // in-memory readings while DB down

  // Normalization boot defaults (DB settings override after calibration)
  SOIL_DRY_RAW: z.coerce.number().int().min(0).max(4095).default(3000),
  SOIL_WET_RAW: z.coerce.number().int().min(0).max(4095).default(1200),

  // Loop
  RULES_TICK_MS: z.coerce.number().int().default(1000),
  RETENTION_DAYS: z.coerce.number().int().default(90),
  WEATHER_MODE: z.enum(['disabled', 'observe', 'enabled']).default('disabled'),
  WEATHER_LATITUDE: coordinate(-90, 90),
  WEATHER_LONGITUDE: coordinate(-180, 180),
  OPENROUTER_API_KEY: z.string().trim().min(1).optional(),
  OPENROUTER_MODEL: z.string().regex(/^[A-Za-z0-9._:/-]+$/).default('google/gemma-4-26b-a4b-it:free'),
  CLOUD_ENABLED: bool.default('false'),
  CLOUD_URL: z.string().optional(),
  CLOUD_EDGE_ID: z.string().optional(),
  CLOUD_TOKEN: z.string().optional(),
}).superRefine((e, ctx) => {
  if (e.CLOUD_ENABLED) {
    try {
      const url = new URL(e.CLOUD_URL ?? '');
      if (url.origin !== e.CLOUD_URL || (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && LOOPBACK.includes(url.hostname)))) throw new Error();
    } catch {
      ctx.addIssue({ code: 'custom', path: ['CLOUD_URL'], message: 'Expected HTTPS origin or local HTTP origin' });
    }
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(e.CLOUD_EDGE_ID ?? '')) {
      ctx.addIssue({ code: 'custom', path: ['CLOUD_EDGE_ID'], message: 'Set a unique Edge identifier' });
    }
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(e.CLOUD_TOKEN ?? '')) {
      ctx.addIssue({ code: 'custom', path: ['CLOUD_TOKEN'], message: 'Set a dedicated 32–128 character token' });
    }
  }
  if (!LOOPBACK.includes(e.HTTP_HOST)) {
    ctx.addIssue({ code: 'custom', path: ['HTTP_HOST'], message: 'HTTP_HOST must be a loopback address' });
  }
  try {
    const origin = new URL(e.PUBLIC_ORIGIN);
    const localHttp = e.NODE_ENV !== 'production' && origin.protocol === 'http:' &&
      LOOPBACK.includes(origin.hostname) && Number(origin.port || '80') === e.HTTP_PORT;
    if (origin.origin !== e.PUBLIC_ORIGIN || (origin.protocol !== 'https:' && !localHttp)) throw new Error();
  } catch {
    ctx.addIssue({
      code: 'custom',
      path: ['PUBLIC_ORIGIN'],
      message: 'Use an HTTPS origin without a path, or the matching HTTP loopback origin in development',
    });
  }
  for (const entry of e.ALLOWED_ORIGINS) {
    try {
      if (entry.startsWith('https://*.')) {
        const rest = entry.slice('https://*.'.length);
        const url = new URL(`https://${rest}`);
        if (url.origin !== `https://${rest}` || !url.hostname.includes('.') || url.hostname.includes('*')) throw new Error();
      } else {
        const url = new URL(entry);
        if (entry.includes('*') || url.origin !== entry || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new Error();
      }
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['ALLOWED_ORIGINS'],
        message: `Invalid origin pattern "${entry}"; use exact http(s) origins or https://*.domain.tld`,
      });
    }
  }
  if (e.SOIL_DRY_RAW === e.SOIL_WET_RAW) {
    ctx.addIssue({ code: 'custom', message: 'SOIL_DRY_RAW must differ from SOIL_WET_RAW' });
  }
  if (e.WEATHER_MODE !== 'disabled' && (e.WEATHER_LATITUDE === undefined || e.WEATHER_LONGITUDE === undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: ['WEATHER_MODE'],
      message: 'observe and enabled require WEATHER_LATITUDE and WEATHER_LONGITUDE',
    });
  }
});

export type Env = z.infer<typeof EnvSchema>;
