import type { FastifyInstance, RouteHandlerMethod, onRequestHookHandler } from 'fastify';

type Hooks = { readAccount: onRequestHookHandler; writeAccount: onRequestHookHandler; adminRead: onRequestHookHandler; adminWrite: onRequestHookHandler };
type Handlers = { getSession: RouteHandlerMethod; login: RouteHandlerMethod; logout: RouteHandlerMethod; changePassword: RouteHandlerMethod; listUsers: RouteHandlerMethod; createUser: RouteHandlerMethod; updateUser: RouteHandlerMethod; resetPassword: RouteHandlerMethod };

export function registerAccountRoutes(app: FastifyInstance, hooks: Hooks, handlers: Handlers): void {
  const { readAccount, writeAccount, adminRead, adminWrite } = hooks;
  app.get('/api/auth/session', { onRequest: readAccount }, handlers.getSession);

  app.post('/api/auth/login', handlers.login);

  app.post('/api/auth/logout', handlers.logout);

  app.post('/api/auth/password', { onRequest: writeAccount }, handlers.changePassword);

  app.get('/api/users', { onRequest: adminRead }, handlers.listUsers);

  app.post('/api/users', { onRequest: adminWrite }, handlers.createUser);

  app.patch<{ Params: { id: string } }>('/api/users/:id', { onRequest: adminWrite }, handlers.updateUser);

  app.post<{ Params: { id: string } }>('/api/users/:id/password', { onRequest: adminWrite }, handlers.resetPassword);
}
