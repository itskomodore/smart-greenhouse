import { createAdviceRouteController } from '../controllers/weather.controller.js';
export function registerAdviceRoute(...args: Parameters<typeof createAdviceRouteController>): void {
  const [app, requireViewer] = args;
  const controller = createAdviceRouteController(...args);
  app.get('/api/irrigation/advice', { onRequest: requireViewer }, controller.advice);
}
