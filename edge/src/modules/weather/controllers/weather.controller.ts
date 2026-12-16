import type { FastifyInstance } from 'fastify';
import type { createAuth } from '../../accounts/controllers/account.controller.js';
import { DISABLED_ADVICE,type IrrigationAdvice } from '../services/weather-advice.service.js';

import type { RouteHandlerMethod } from 'fastify';

export function createAdviceRouteController(_app: FastifyInstance, _requireViewer: ReturnType<ReturnType<typeof createAuth>['protect']>, irrigationAdvice?: () => IrrigationAdvice) {
  const advice: RouteHandlerMethod = async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return irrigationAdvice?.() ?? DISABLED_ADVICE;
  };

  return { advice };
}
