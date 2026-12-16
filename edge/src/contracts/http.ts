import type { z } from 'zod';
import type { adviceSchema, calibrationResponseSchema, latestSchema, pumpResponseSchema, statusSchema } from './runtime-http.js';

/** Dashboard response types derived from the shared runtime schemas. */
export type IrrigationAdvice = z.infer<typeof adviceSchema>;
export type Status = z.infer<typeof statusSchema>;
export type NodeStatus = Status['nodes'][string];
export type NetworkInfo = NonNullable<Status['network']>;
export type NetAddress = NetworkInfo['thread'][number];
export type Latest = z.infer<typeof latestSchema>;
export type PumpAccepted = z.infer<typeof pumpResponseSchema>;
export type CalibrateResult = z.infer<typeof calibrationResponseSchema>;
