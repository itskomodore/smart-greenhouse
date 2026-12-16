import { createPumpRouteController } from '../controllers/pump.controller.js';
export function registerPumpRoute(deps: Parameters<typeof createPumpRouteController>[0]): void {
  const controller = createPumpRouteController(deps);
  deps.app.post('/api/pump', { onRequest: deps.requireOperator }, controller.requestPump);
}
