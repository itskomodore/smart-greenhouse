import type { FastifyInstance } from 'fastify';
import { errorMessage,tryWithin } from '../../../infrastructure/deadline.js';
import type { ApiRepo } from '../../../infrastructure/ports.js';
import { downsample } from '../services/downsample.js';
import type { LruMap } from '../../../infrastructure/lru-map.js';
import { mergeLastSeen, newestReading } from '../services/reading-state.js';
import { dbUnavailable,validationError } from '../../../infrastructure/http/errors.js';
import {
READINGS_DEFAULT_LIMIT,READINGS_DEFAULT_WINDOW_MS,
READINGS_MAX_LIMIT,ReadingsQuerySchema
} from '../../../contracts/sensor-http.validation.js';
import { zodIssues } from '../../../infrastructure/http/errors.js';
import type { Logger } from '../../../infrastructure/logger.js';
import type { Reading } from '../../../types.js';
import type { createAuth } from '../../accounts/controllers/account.controller.js';

interface ReadingsRouteDeps {
  app: FastifyInstance;
  requireViewer: ReturnType<ReturnType<typeof createAuth>['protect']>;
  repo: ApiRepo;
  tracker: { lastReading: Reading | null; nodeSeen: LruMap<string> };
  dbReadMs: number;
  now: () => number;
  ageSeconds: (ts: string) => number;
  log: Logger;
}

/** Read-only sensor history endpoints. */
import type { RouteHandlerMethod } from 'fastify';

export function createReadingsRoutesController(deps: ReadingsRouteDeps) {
  const { repo, tracker, dbReadMs, now, ageSeconds, log } = deps;
  const latest: RouteHandlerMethod = async () => {
    const [db, dbNodes] = await Promise.all([
      tryWithin(repo.latestReading(), dbReadMs),
      tryWithin(repo.nodeLastSeen(), dbReadMs),
    ]);
    const reading = newestReading(db.ok ? db.value : null, tracker.lastReading);
    const nodes = mergeLastSeen(dbNodes.ok ? dbNodes.value : {}, tracker.nodeSeen.entries());
    return { reading, age_s: reading ? ageSeconds(reading.ts) : null, nodes };
  };

  const readings: RouteHandlerMethod = async (req, reply) => {
    const q = ReadingsQuerySchema.safeParse(req.query);
    if (!q.success) return reply.code(400).send(validationError(zodIssues(q.error)));
    const limit = q.data.limit ?? READINGS_DEFAULT_LIMIT;
    const toMs = q.data.to !== undefined ? Date.parse(q.data.to) : now();
    const fromMs = q.data.from !== undefined ? Date.parse(q.data.from) : toMs - READINGS_DEFAULT_WINDOW_MS;
    if (fromMs > toMs) {
      return reply.code(400).send(validationError([{ path: 'from', message: 'from must be <= to' }]));
    }
    try {
      const rows = await repo.readings({
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        limit: READINGS_MAX_LIMIT,
        ...(q.data.node_id !== undefined ? { node_id: q.data.node_id } : {}),
      });
      return { readings: downsample(rows, limit) };
    } catch (err) {
      log.error({ err: errorMessage(err) }, 'readings query failed');
      return reply.code(503).send(dbUnavailable('readings'));
    }
  };

  return { latest, readings };
}
