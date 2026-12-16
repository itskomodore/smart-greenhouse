import type { FastifyInstance } from 'fastify';
import { errorMessage } from '../../../infrastructure/deadline.js';
import type { ApiRepo } from '../../../infrastructure/ports.js';
import { dbUnavailable,validationError } from '../../../infrastructure/http/errors.js';
import { zodIssues } from '../../../infrastructure/http/errors.js';
import { EVENTS_DEFAULT_LIMIT, EventsQuerySchema } from '../../../contracts/irrigation.validation.js';
import type { Logger } from '../../../infrastructure/logger.js';
import type { createAuth } from '../../accounts/controllers/account.controller.js';

import type { RouteHandlerMethod } from 'fastify';

export function createEventRoutesController(_app: FastifyInstance, _requireViewer: ReturnType<ReturnType<typeof createAuth>['protect']>, repo: ApiRepo, log: Logger) {
  const events: RouteHandlerMethod = async (req, reply) => {
    const q = EventsQuerySchema.safeParse(req.query);
    if (!q.success) return reply.code(400).send(validationError(zodIssues(q.error)));
    try {
      const events = await repo.recentEvents(q.data.limit ?? EVENTS_DEFAULT_LIMIT);
      return { events };
    } catch (err) {
      log.error({ err: errorMessage(err) }, 'events query failed');
      return reply.code(503).send(dbUnavailable('events'));
    }
  };

  return { events };
}
