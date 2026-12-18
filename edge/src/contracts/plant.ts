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
export const plantSuggestionSchema = z.object({ suggested_patch: plantConfigSchema.partial().strict(), reason: z.string().max(2000), missing_information: z.array(z.string().max(300)).max(20) }).strict();
export const plantProfileResponseSchema = z.object({ profile: plantProfileSchema.nullable() });
export const plantOptionsResponseSchema = z.object({ current: plantConfigSchema, default: plantConfigSchema, settings_version: z.string().length(64) });
export type PlantProfile = z.infer<typeof plantProfileSchema>;
export type PlantConfig = z.infer<typeof plantConfigSchema>;
export type PlantChange = z.infer<typeof plantChangeSchema>;
