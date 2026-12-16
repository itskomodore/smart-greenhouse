import { createEventRoutesController } from '../controllers/irrigation-events.controller.js';
export function registerEventRoutes(...args: Parameters<typeof createEventRoutesController>): void {
  const [app, requireViewer] = args;
  const controller = createEventRoutesController(...args);
  app.get('/api/events', { onRequest: requireViewer }, controller.events);
}
