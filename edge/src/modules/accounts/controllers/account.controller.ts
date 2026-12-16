import type { FastifyInstance,RouteHandlerMethod } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { loginSchema, changePasswordSchema, createUserSchema, updateUserSchema, resetPasswordSchema } from '../../../contracts/accounts.js';
import { errorBody } from '../../../infrastructure/http/errors.js';
import { registerAccountRoutes } from '../routes/account.routes.js';
import { createAuthContext,type AuthOptions } from '../services/auth.service.js';
import { hashPassword,verifyPassword } from '../services/password.service.js';

const SESSION_SECONDS = 8 * 60 * 60;

export function createAuth(options: AuthOptions) {
  const { store, now, disconnect, log, cookieName, cookieFlags, hashToken, readToken, clearCookie,
    checkOrigin, unauthorized, invalid, notFound, checkLimits, activeSession, protect, session, authOperation } = createAuthContext(options);

  function register(app: FastifyInstance): void {
    const readAccount = protect('viewer', { allowPasswordChange: true });
    const writeAccount = protect('viewer', { write: true, allowPasswordChange: true });
    const adminRead = protect('admin');
    const adminWrite = protect('admin', { write: true });

    const getSession: RouteHandlerMethod = async (req) => ({ user: session(req).user });

    const login: RouteHandlerMethod = async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!checkOrigin(req, reply)) return reply;
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      const { username: account, password: supplied } = parsed.data;
      if (!checkLimits(req, account, reply)) return reply;
      return authOperation(reply, async () => {
        const credentials = await store.findCredentials(account);
        const valid = await verifyPassword(supplied, credentials?.user.disabled ? null : credentials?.passwordHash ?? null);
        if (!valid || !credentials || credentials.user.disabled) return unauthorized(reply, 'invalid username or password');
        const token = randomBytes(32).toString('base64url');
        const tokenHash = hashToken(token);
        const created = await store.createSession(credentials.user.id, credentials.passwordHash,
          tokenHash, now() + SESSION_SECONDS * 1000);
        if (!created) return unauthorized(reply, 'invalid username or password');
        const authenticated = await activeSession(tokenHash);
        if (!authenticated) return unauthorized(reply, 'invalid username or password');
        const previous = readToken(req);
        if (previous) {
          await store.revokeSession(previous);
          disconnect({ tokenHash: previous });
        }
        reply.header('Set-Cookie', `${cookieName}=${token}; Max-Age=${SESSION_SECONDS}; ${cookieFlags}`);
        return { user: authenticated.user };
      });
    };

    const logout: RouteHandlerMethod = async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!checkOrigin(req, reply)) return reply;
      return authOperation(reply, async () => {
        const tokenHash = readToken(req);
        if (tokenHash) {
          await store.revokeSession(tokenHash);
          disconnect({ tokenHash });
        }
        clearCookie(reply);
        return { ok: true };
      });
    };

    const changePassword: RouteHandlerMethod = async (req, reply) => {
      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      const { current_password, new_password } = parsed.data;
      const actor = session(req).user;
      if (!checkLimits(req, actor.username, reply)) return reply;
      if (current_password === new_password) {
        return reply.code(400).send(errorBody('validation_error', 'choose a different password'));
      }
      return authOperation(reply, async () => {
        const credentials = await store.findCredentials(actor.username);
        const valid = await verifyPassword(current_password, credentials?.passwordHash ?? null);
        if (!valid || !credentials || credentials.user.disabled) {
          return reply.code(403).send(errorBody('forbidden', 'current password is incorrect'));
        }
        const changed = await store.changePassword(actor.id, credentials.passwordHash, await hashPassword(new_password));
        if (!changed) return reply.code(409).send(errorBody('account_conflict', 'account changed; sign in again'));
        disconnect({ userId: actor.id });
        clearCookie(reply);
        log.info({ user_id: actor.id }, 'password changed');
        return { ok: true };
      });
    };

    const listUsers: RouteHandlerMethod = async (_req, reply) =>
      authOperation(reply, async () => ({ users: await store.listUsers() }));

    const createUser: RouteHandlerMethod = async (req, reply) => {
      const parsed = createUserSchema.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      return authOperation(reply, async () => {
        const data = parsed.data;
        const user = await store.createUser(data.username, data.role, await hashPassword(data.password));
        log.info({ user_id: session(req).user.id, target_user_id: user.id, role: user.role }, 'account created');
        return reply.code(201).send({ user });
      });
    };

    const updateUser: RouteHandlerMethod = async (req, reply) => {
      const parsed = updateUserSchema.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      if (!z.string().uuid().safeParse((req.params as { id: string }).id).success) return notFound(reply);
      return authOperation(reply, async () => {
        const user = await store.updateUser((req.params as { id: string }).id, parsed.data);
        if (!user) return notFound(reply);
        disconnect({ userId: user.id });
        log.info({ user_id: session(req).user.id, target_user_id: user.id, role: user.role, disabled: user.disabled }, 'account updated');
        return { user };
      });
    };

    const resetPassword: RouteHandlerMethod = async (req, reply) => {
      const parsed = resetPasswordSchema.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      if (!z.string().uuid().safeParse((req.params as { id: string }).id).success) return notFound(reply);
      return authOperation(reply, async () => {
        const user = await store.resetPassword((req.params as { id: string }).id, await hashPassword(parsed.data.password));
        if (!user) return notFound(reply);
        disconnect({ userId: user.id });
        log.info({ user_id: session(req).user.id, target_user_id: user.id }, 'account password reset');
        return { user };
      });
    };

    registerAccountRoutes(app, { readAccount, writeAccount, adminRead, adminWrite }, { getSession, login, logout, changePassword, listUsers, createUser, updateUser, resetPassword });
  }

  return { activeSession, protect, session, register };
}
