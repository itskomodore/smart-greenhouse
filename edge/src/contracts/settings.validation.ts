import { z } from 'zod';

const MAX_RUN_LIMIT_S = 600;

/** Partial Settings. Unknown keys are rejected so typos do not pass silently. */
export const SettingsPatchSchema = z
  .object({
    low_threshold: z.number().min(0).max(100),
    high_threshold: z.number().min(0).max(100),
    max_run_s: z.number().int().min(1).max(MAX_RUN_LIMIT_S),
    daily_max_s: z.number().int().min(0),
    min_interval_s: z.number().int().min(0),
    command_expiry_s: z.number().int().min(5).max(300),
    command_max_retries: z.number().int().min(1).max(5),
    stale_timeout_s: z.number().int().min(60).max(86400),
    max_soil_jump_pct: z.number().min(0).max(100),
    auto_enabled: z.boolean(),
    soil_dry_raw: z.number().int().min(0).max(4095),
    soil_wet_raw: z.number().int().min(0).max(4095),
    retention_days: z.number().int().min(0).max(3650), // 0 = retention disabled (db/retention.ts)
  })
  .partial()
  .strict();

export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const CalibrateParamSchema = z.enum(['dry', 'wet']);
