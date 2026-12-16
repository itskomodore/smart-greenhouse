import { z } from 'zod';
export { userResponseSchema, usersResponseSchema, okResponseSchema } from './accounts.js';
import { alarmSchema, commandSchema, irrigationEventSchema, pumpStateSchema, readingSchema, settingsSchema } from './runtime-telemetry.js';

export const adviceSchema = z.object({ mode: z.enum(['disabled', 'observe', 'enabled']), forecast_status: z.enum(['disabled', 'unavailable', 'fresh', 'stale']), forecast_fetched_at: z.string().nullable(), recommendation: z.enum(['threshold', 'defer']), reason: z.string(), defer_until: z.string().nullable(), evaluated_at: z.string().nullable() });
const address = z.object({ address: z.string(), kind: z.enum(['link-local', 'ula', 'global', 'ipv4']), coap_url: z.string() });
const network = z.object({ coap_port: z.number(), thread_iface: z.string(), thread_iface_present: z.boolean(), thread: z.array(address), lan: z.array(address), error: z.string().optional() });
export const statusSchema = z.object({ now: z.string(), uptime_s: z.number(), pump: z.object({ state: pumpStateSchema, since: z.string().nullable(), command: commandSchema.nullable() }), nodes: z.record(z.object({ last_seen: z.string(), age_s: z.number(), stale: z.boolean() })), alarms: z.array(alarmSchema), db: z.boolean(), auto_enabled: z.boolean(), daily_runtime_s: z.number(), network: network.nullable().optional() });
export const latestSchema = z.object({ reading: readingSchema.nullable(), age_s: z.number().nullable(), nodes: z.record(z.string()) });
export const readingsResponseSchema = z.object({ readings: z.array(readingSchema) });
export const eventsResponseSchema = z.object({ events: z.array(irrigationEventSchema) });
export const settingsResponseSchema = settingsSchema;
export const pumpResponseSchema = z.object({ command: commandSchema, duplicate: z.boolean(), pump: pumpStateSchema.optional() });
export const calibrationResponseSchema = z.object({ soil_dry_raw: z.number(), soil_wet_raw: z.number(), captured_raw: z.number() });
export const errorResponseSchema = z.object({ error: z.string(), message: z.string() }).passthrough();
