import { createSettingsRoutesController } from '../controllers/settings.controller.js';
export function registerSettingsRoutes(deps: Parameters<typeof createSettingsRoutesController>[0]): void {
  const controller = createSettingsRoutesController(deps);
  deps.app.get('/api/settings', { onRequest: deps.requireViewer }, controller.getSettings);
  deps.app.put('/api/settings', { onRequest: deps.requireAdmin }, controller.updateSettings);
  deps.app.post<{ Params: { which: string } }>('/api/calibrate/:which', { onRequest: deps.requireAdmin }, controller.calibrate);
}
