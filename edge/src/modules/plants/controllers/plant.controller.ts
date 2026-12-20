import type { RouteHandlerMethod } from 'fastify';
import { plantChangeSchema, plantSuggestionRequestSchema } from '../../../contracts/plant.js';
import { errorBody } from '../../../infrastructure/http/errors.js';
import { TokenBucket } from '../../../infrastructure/http/rate-limit.js';
import { OpenRouterError } from '../../../integrations/openrouter/adapter.js';
import { createPlantService, PlantConflict, PlantInvalid, type PlantServiceDeps } from '../services/plant.service.js';

export function createPlantController(deps: PlantServiceDeps) {
  const service = createPlantService(deps);
  const limiter = new TokenBucket(3, 20_000, Date.now);
  const profile: RouteHandlerMethod = async () => service.profile();
  const options: RouteHandlerMethod = async () => service.options();
  const suggest: RouteHandlerMethod = async (req, reply) => {
    const input = plantSuggestionRequestSchema.safeParse(req.body);
    if (!input.success) return reply.code(400).send(errorBody('invalid_request', 'Invalid plant profile'));
    try { service.checkVersion(input.data.settings_version); }
    catch (error) {
      if (error instanceof PlantConflict) return reply.code(409).send(errorBody('settings_changed', 'Settings or plant profile changed'));
      throw error;
    }
    if (!deps.apiKey) return reply.code(503).send(errorBody('ai_unavailable', 'OpenRouter is not configured'));
    if (!limiter.take().ok) return reply.code(429).send(errorBody('rate_limited', 'Too many AI requests'));
    try { return await service.suggest(input.data.profile, input.data.settings_version); }
    catch (err) {
      deps.log?.warn({ err }, 'plant suggestion failed');
      if (err instanceof OpenRouterError) {
        if (err.kind === 'rate_limited') {
          return reply.code(429).send(errorBody('rate_limited', 'AI provider is temporarily rate-limited. Try again in a moment.'));
        }
        if (err.kind === 'auth') {
          return reply.code(502).send(errorBody('ai_unavailable', 'OpenRouter API key was rejected'));
        }
        if (err.kind === 'timeout') {
          return reply.code(504).send(errorBody('ai_timeout', 'AI request timed out. Try again.'));
        }
      }
      return reply.code(502).send(errorBody('ai_unavailable', 'Could not generate a valid suggestion'));
    }
  };
  const change: RouteHandlerMethod = async (req, reply) => {
    const input = plantChangeSchema.safeParse(req.body);
    if (!input.success) return reply.code(400).send(errorBody('invalid_request', 'Invalid plant profile or configuration'));
    try { return service.change(input.data); }
    catch (error) {
      if (error instanceof PlantConflict) return reply.code(409).send(errorBody('settings_changed', 'Settings or plant profile changed'));
      if (error instanceof PlantInvalid) return reply.code(400).send(errorBody('invalid_request', 'Invalid settings'));
      return reply.code(503).send(errorBody('db_unavailable', 'Could not save plant profile'));
    }
  };
  return { profile, options, suggest, change };
}
