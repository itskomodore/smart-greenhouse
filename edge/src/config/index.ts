import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { EnvSchema, type Env } from './schema.js';
import { SETTINGS_DEFAULTS, type Settings } from '../types.js';

export type { Env };

/** Load local configuration without overriding values set by the shell or service manager. */
export function loadDotEnv(): void {
  const path = resolve(process.cwd(), '.env');
  if (existsSync(path)) process.loadEnvFile(path);
}

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

function issuesOf(error: z.ZodError): string[] {
  return error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}

/**
 * Parse and validate process env. Throws ConfigError listing every bad key.
 * `source` defaults to process.env; pass an object in tests.
 */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Env {
  const r = EnvSchema.safeParse(source);
  if (!r.success) throw new ConfigError(issuesOf(r.error));
  return r.data;
}

/**
 * DB-only subset for CLIs that run without HTTP or dashboard configuration.
 */
export function loadDbConfig(
  source: NodeJS.ProcessEnv = process.env,
): Pick<Env, 'DB_PATH' | 'LOG_LEVEL'> {
  const DbOnly = EnvSchema.innerType().pick({ DB_PATH: true, LOG_LEVEL: true });
  const r = DbOnly.safeParse(source);
  if (!r.success) throw new ConfigError(issuesOf(r.error));
  return r.data;
}

/**
 * Boot defaults for runtime settings: SETTINGS_DEFAULTS overridden by the env values
 * that exist as boot-time knobs (calibration + retention). DB `settings` override these.
 */
export function bootSettingsDefaults(env: Pick<Env, 'SOIL_DRY_RAW' | 'SOIL_WET_RAW' | 'RETENTION_DAYS'>): Settings {
  return {
    ...SETTINGS_DEFAULTS,
    soil_dry_raw: env.SOIL_DRY_RAW,
    soil_wet_raw: env.SOIL_WET_RAW,
    retention_days: env.RETENTION_DAYS,
  };
}
