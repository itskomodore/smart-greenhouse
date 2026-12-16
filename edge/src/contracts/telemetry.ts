import { z } from 'zod';
import { alarmSchema, commandSchema, irrigationEventSchema, pumpStateSchema, readingSchema, settingsSchema, sseEventSchema } from './runtime-telemetry.js';

/** Shared wire types derived from their runtime schemas. */
export type Reading = z.infer<typeof readingSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type Command = z.infer<typeof commandSchema>;
export type CommandType = Command['type'];
export type CommandState = Command['state'];
export type Trigger = Command['trigger'];
export type PumpState = z.infer<typeof pumpStateSchema>;
export type IrrigationEvent = z.infer<typeof irrigationEventSchema>;
export type IrrigationResult = IrrigationEvent['result'];
export type Alarm = z.infer<typeof alarmSchema>;
export type AlarmCode = Alarm['code'];
export type SseEvent = z.infer<typeof sseEventSchema>;
