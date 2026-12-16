import { createReadingsRoutesController } from '../controllers/sensor.controller.js';
export function registerReadingsRoutes(deps: Parameters<typeof createReadingsRoutesController>[0]): void {
  const controller = createReadingsRoutesController(deps);
  deps.app.get('/api/latest', { onRequest: deps.requireViewer }, controller.latest);
  deps.app.get('/api/readings', { onRequest: deps.requireViewer }, controller.readings);
}
