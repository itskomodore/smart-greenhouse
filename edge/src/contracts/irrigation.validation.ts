import { z } from 'zod';

const EVENTS_MAX_LIMIT = 100;
export const EVENTS_DEFAULT_LIMIT = 10;

const Uuid = z.string().uuid();

export const PumpBodySchema = z.discriminatedUnion('cmd', [
  z.object({ cmd: z.literal('on'), duration_s: z.number().finite(), id: Uuid.optional() }).strict(),
  z.object({ cmd: z.literal('off'), id: Uuid.optional() }).strict(),
]);

export type PumpBody = z.infer<typeof PumpBodySchema>;

/** Integer duration clamped to 1..maxRunS (docs/API.md: the API clamps before the controller). */
export function clampDurationS(requested: number, maxRunS: number): number {
  return Math.min(maxRunS, Math.max(1, Math.round(requested)));
}

/** ?wait_ms on POST /api/pump: integer 0..5000 (string form validated by regex, then range). */
export const PumpQuerySchema = z.object({
  wait_ms: z
    .string()
    .regex(/^(0|[1-9]\d{0,3})$/, 'must be an integer 0..5000')
    .refine((v) => Number(v) <= 5000, 'must be an integer 0..5000')
    .optional(),
});

export const EventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(EVENTS_MAX_LIMIT).optional(),
});

