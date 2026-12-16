import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import { createPlantController } from '../controllers/plant.controller.js';
import type { PlantServiceDeps } from '../services/plant.service.js';

export function registerPlantRoutes(app: FastifyInstance, viewer: onRequestHookHandler, admin: onRequestHookHandler, deps: PlantServiceDeps): void {
  const controller = createPlantController(deps);
  app.get('/api/plant-profile', { onRequest: viewer }, controller.profile);
  app.get('/api/plant-profile/config-options', { onRequest: viewer }, controller.options);
  app.post('/api/plant-profile/config-suggestion', { onRequest: admin }, controller.suggest);
  app.put('/api/plant-profile', { onRequest: admin }, controller.change);
}
