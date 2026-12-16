import { z } from 'zod';

const NODE_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
export const READINGS_DEFAULT_LIMIT = 1000;
export const READINGS_MAX_LIMIT = 5000;
export const READINGS_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_TRACKED_NODES = 256;

const ISO_LIKE_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const IsoParam = z
  .string()
  .max(40)
  .regex(ISO_LIKE_RE, 'must be an ISO-8601 timestamp')
  .refine((v) => !Number.isNaN(Date.parse(v)), 'must be an ISO-8601 timestamp');

export const ReadingsQuerySchema = z.object({
  from: IsoParam.optional(),
  to: IsoParam.optional(),
  limit: z.coerce.number().int().min(1).max(READINGS_MAX_LIMIT).optional(),
  node_id: z.string().regex(NODE_ID_RE, 'invalid node_id').optional(),
});

