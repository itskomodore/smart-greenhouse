import { z } from 'zod';

export const sensorPayloadSchema = z.object({
  t: z.number().finite().min(-40).max(85),
  rh: z.number().finite().min(0).max(100),
  light: z.number().int().min(0).max(4095),
  soil: z.number().int().min(0).max(4095),
  id: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/).optional(),
});

export const actuatorPutReplySchema = z.object({
  id: z.string(), pump: z.enum(['on', 'off']), remaining_s: z.number().optional(),
});
export const actuatorPutRequestSchema = z.discriminatedUnion('cmd', [
  z.object({ cmd: z.literal('on'), max_s: z.number().int().min(1).max(600), id: z.string().min(1), exp: z.string().min(1) }).strict(),
  z.object({ cmd: z.literal('off'), id: z.string().min(1), exp: z.string().min(1) }).strict(),
]);
export const actuatorStateReplySchema = z.object({
  id: z.string().nullable(), pump: z.enum(['on', 'off']), remaining_s: z.number().optional(),
});
