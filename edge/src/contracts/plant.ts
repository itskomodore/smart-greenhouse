import { z } from 'zod';
import { SettingsPatchSchema } from './settings.validation.js';

export const plantConfigSchema = SettingsPatchSchema.required().pick({ low_threshold: true, high_threshold: true, max_run_s: true, daily_max_s: true, min_interval_s: true });
export function plantConfigOf(settings: PlantConfig): PlantConfig {
  const { low_threshold, high_threshold, max_run_s, daily_max_s, min_interval_s } = settings;
  return plantConfigSchema.parse({ low_threshold, high_threshold, max_run_s, daily_max_s, min_interval_s });
}
export const plantProfileSchema = z.object({ name: z.string().trim().min(1).max(100), growth_stage: z.string().trim().max(100), soil_type: z.string().trim().max(150), notes: z.string().trim().max(500) }).strict();
export const plantSuggestionRequestSchema = z.object({ profile: plantProfileSchema, settings_version: z.string().length(64) }).strict();
export const plantChangeSchema = z.discriminatedUnion('config_choice', [
  z.object({ profile: plantProfileSchema, config_choice: z.literal('current'), settings_version: z.string().length(64) }).strict(),
  z.object({ profile: plantProfileSchema, config_choice: z.literal('default'), settings_version: z.string().length(64) }).strict(),
  z.object({ profile: plantProfileSchema, config_choice: z.literal('custom'), settings_version: z.string().length(64), custom_config: plantConfigSchema }).strict(),
]);
const metricStatsSchema = z.object({
  min: z.number(),
  avg: z.number(),
  max: z.number(),
  count: z.number(),
}).strict();
export const telemetrySummarySchema = z.object({
  window_days: z.number(),
  sample_count: z.number(),
  span_hours: z.number(),
  latest_age_s: z.number().nullable(),
  nodes: z.array(z.string()),
  stats: z.object({
    soil_pct: metricStatsSchema.nullable(),
    t: metricStatsSchema.nullable(),
    rh: metricStatsSchema.nullable(),
    light_pct: metricStatsSchema.nullable(),
    vpd_kpa_avg: z.number().nullable(),
  }).strict(),
  watering: z.object({
    total_runs: z.number(),
    auto_runs: z.number(),
    manual_runs: z.number(),
    failed_or_aborted_runs: z.number(),
    total_runtime_s: z.number(),
    avg_run_s: z.number().nullable(),
    max_run_s: z.number().nullable(),
    runs_per_day: z.number(),
    median_interval_s: z.number().nullable(),
  }).strict(),
  soil_dynamics: z.object({
    runs_with_rebound: z.number(),
    runs_without_response: z.number(),
    rebound_pct_avg: z.number().nullable(),
    rebound_per_10s_avg: z.number().nullable(),
    dry_down_pct_per_hour: z.number().nullable(),
  }).strict(),
}).strict();
export const plantSuggestionSchema = z.object({ suggested_patch: plantConfigSchema.partial().strict(), reason: z.string().max(2000), missing_information: z.array(z.string().max(300)).max(20) }).strict();
export const plantSuggestionResponseSchema = plantSuggestionSchema.extend({ settings_version: z.string().length(64), telemetry_summary: telemetrySummarySchema }).strict();
export const plantProfileResponseSchema = z.object({ profile: plantProfileSchema.nullable() });
export const plantOptionsResponseSchema = z.object({ current: plantConfigSchema, default: plantConfigSchema, settings_version: z.string().length(64) });
export type PlantProfile = z.infer<typeof plantProfileSchema>;
export type PlantConfig = z.infer<typeof plantConfigSchema>;
export type PlantChange = z.infer<typeof plantChangeSchema>;
