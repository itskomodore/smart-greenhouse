import { z } from 'zod';

export const pumpStateSchema = z.enum(['on', 'off', 'unknown']);
export const readingSchema = z.object({
  id: z.number().optional(), node_id: z.string(), ts: z.string(),
  t: z.number().nullable(), rh: z.number().nullable(),
  light_raw: z.number().nullable(), soil_raw: z.number().nullable(),
  soil_pct: z.number().nullable(), light_pct: z.number().nullable(),
});
export const settingsSchema = z.object({ low_threshold: z.number(), high_threshold: z.number(), max_run_s: z.number(), daily_max_s: z.number(), min_interval_s: z.number(), command_expiry_s: z.number(), command_max_retries: z.number(), stale_timeout_s: z.number(), max_soil_jump_pct: z.number(), auto_enabled: z.boolean(), soil_dry_raw: z.number(), soil_wet_raw: z.number(), retention_days: z.number() });
export const commandSchema = z.object({ id: z.string(), ts: z.string(), type: z.enum(['pump_on', 'pump_off', 'pump_query']), state: z.enum(['pending', 'sent', 'acked', 'failed', 'expired']), expires_at: z.string(), ack_ts: z.string().nullable(), max_s: z.number().nullable(), attempts: z.number(), trigger: z.enum(['auto', 'manual', 'recovery']), reason: z.string(), last_error: z.string().nullable() });
export const irrigationEventSchema = z.object({ id: z.number().optional(), ts_start: z.string(), ts_end: z.string().nullable(), trigger: z.enum(['auto', 'manual']), reason: z.string(), result: z.enum(['running', 'completed', 'stopped', 'failed', 'aborted']) });
export const alarmSchema = z.object({ code: z.enum(['sensor_stale', 'actuator_unreachable', 'pump_failed', 'actuator_state_unknown', 'soil_jump_ignored', 'daily_cap_reached', 'db_down']), since: z.string(), message: z.string(), severity: z.enum(['warn', 'critical']) });
export const sseEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('reading'), data: readingSchema }),
  z.object({ type: z.literal('pump'), data: z.object({ state: pumpStateSchema, command: commandSchema.optional() }) }),
  z.object({ type: z.literal('event'), data: irrigationEventSchema }),
  z.object({ type: z.literal('alarms'), data: z.array(alarmSchema) }),
  z.object({ type: z.literal('settings'), data: settingsSchema }),
]);
