export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
}

export const DEFAULT_OFFLINE_THRESHOLD_MIN = 5;
export const READINGS_RETENTION_DAYS = 365;
