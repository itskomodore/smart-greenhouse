import type { FastifyInstance, RouteHandlerMethod, onRequestHookHandler } from 'fastify';
import { z } from 'zod';
import { errorBody } from '../../../infrastructure/http/errors.js';
import { gardenInput, type GardenRepository } from '../repositories/garden.repository.js';

const key = z.object({ id: z.coerce.number().int().positive().safe() });

export function registerGardenRoutes(
  app: FastifyInstance,
  viewer: onRequestHookHandler,
  admin: onRequestHookHandler,
  store: GardenRepository,
) {
  app.get('/api/garden', { onRequest: viewer }, async () => store.list());
  const save: RouteHandlerMethod = async (req, reply) => {
    const data = gardenInput.safeParse(req.body);
    const id = key.safeParse(req.params);
    if (!data.success || (req.method === 'PUT' && !id.success)) {
      return reply.code(400).send(errorBody('invalid_request', 'Invalid plant details'));
    }
    const result = store.save(data.data, id.data?.id);
    if (result === 'unknown')
      return reply.code(400).send(errorBody('unknown_node', 'Select a registered sensor node'));
    if (result === 'occupied')
      return reply.code(409).send(errorBody('node_in_use', 'Sensor already assigned'));
    if (result === 'missing') return reply.code(404).send(errorBody('not_found', 'Plant no longer exists'));
    return { ok: true };
  };
  app.post('/api/garden', { onRequest: admin }, save);
  app.put('/api/garden/:id', { onRequest: admin }, save);
  app.delete('/api/garden/:id', { onRequest: admin }, async (req, reply) => {
    const id = key.safeParse(req.params);
    if (!id.success || !store.remove(id.data.id))
      return reply.code(404).send(errorBody('not_found', 'Plant no longer exists'));
    return { ok: true };
  });
}
