import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthConflictError, type AuthStore, type Role, type Session } from '../db/auth-store.js';
import type { Logger } from '../log.js';
import { tryWithin } from './deadline.js';
import { errorBody } from './errors.js';
import { AuthBusyError, hashPassword, verifyPassword } from './password.js';
import { LruMap, TokenBucket } from './rate-limit.js';

const ROLE_ORDER: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
const SESSION_SECONDS = 8 * 60 * 60;
const AUTH_TIMEOUT_MS = 1_500;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const username = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{2,31}$/);
const password = z.string().min(15).max(128);
const role = z.enum(['viewer', 'operator', 'admin']);
const loginBody = z.object({ username, password: z.string().min(1).max(128) }).strict();
const changeBody = z.object({ current_password: z.string().min(1).max(128), new_password: password }).strict();
const createBody = z.object({ username, role, password }).strict();
const updateBody = z.object({ role: role.optional(), disabled: z.boolean().optional() }).strict()
  .refine((value) => value.role !== undefined || value.disabled !== undefined);
const resetBody = z.object({ password }).strict();

interface AuthOptions {
  store: AuthStore;
  publicOrigin: string;
  log: Logger;
  now: () => number;
  disconnect: (match: { userId: string } | { tokenHash: string }) => void;
}

export interface AuthenticatedSession extends Session {
  tokenHash: string;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createAuth({ store, publicOrigin, log, now, disconnect }: AuthOptions) {
  const secure = new URL(publicOrigin).protocol === 'https:';
  const cookieName = secure ? '__Host-greenhouse_session' : 'greenhouse_session';
  const cookieFlags = `Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  const sessions = new WeakMap<FastifyRequest, AuthenticatedSession>();
  const ipLimits = new LruMap<TokenBucket>(512);
  const userLimits = new LruMap<TokenBucket>(512);
  const globalLimit = new TokenBucket(12, 3_000, now);

  function readToken(req: FastifyRequest): string | null {
    const values = (req.headers.cookie ?? '').split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${cookieName}=`));
    if (values.length !== 1) return null;
    const token = values[0]!.slice(cookieName.length + 1);
    return tokenPattern.test(token) ? hashToken(token) : null;
  }

  function clearCookie(reply: FastifyReply): void {
    reply.header('Set-Cookie', `${cookieName}=; Max-Age=0; ${cookieFlags}`);
  }

  function checkOrigin(req: FastifyRequest, reply: FastifyReply): boolean {
    if (req.headers.origin === publicOrigin) return true;
    reply.code(403).send(errorBody('invalid_origin', 'request origin is not allowed'));
    return false;
  }

  const unauthorized = (reply: FastifyReply, message = 'sign-in required') =>
    reply.code(401).send(errorBody('unauthorized', message));
  const unavailable = (reply: FastifyReply) =>
    reply.code(503).send(errorBody('auth_unavailable', 'account service unavailable'));
  const invalid = (reply: FastifyReply) =>
    reply.code(400).send(errorBody('validation_error', 'check the username, role, or password fields'));
  const notFound = (reply: FastifyReply) =>
    reply.code(404).send(errorBody('not_found', 'user not found'));
  const limited = (reply: FastifyReply, seconds: number) =>
    reply.code(429).header('Retry-After', String(seconds)).send(errorBody('rate_limited', 'try again later'));

  function bucket(map: LruMap<TokenBucket>, key: string, capacity: number, refill: number): TokenBucket {
    const value = map.get(key) ?? new TokenBucket(capacity, refill, now);
    map.set(key, value);
    return value;
  }

  function checkLimits(req: FastifyRequest, account: string, reply: FastifyReply): boolean {
    for (const limit of [bucket(ipLimits, req.ip, 10, 6_000), bucket(userLimits, account, 5, 12_000), globalLimit]) {
      const result = limit.take();
      if (!result.ok) {
        limited(reply, result.retryAfterS);
        return false;
      }
    }
    return true;
  }

  async function activeSession(tokenHash: string): Promise<Session | null> {
    const r = await tryWithin(store.getSession(tokenHash), AUTH_TIMEOUT_MS);
    if (!r.ok) throw r.error;
    if (r.value === null || r.value.user.disabled || r.value.expiresAt <= now()) return null;
    return r.value;
  }

  function protect(minRole: Role, options: { write?: boolean; allowPasswordChange?: boolean } = {}) {
    return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
      reply.header('Cache-Control', 'no-store');
      const tokenHash = readToken(req);
      if (!tokenHash) { unauthorized(reply); return; }
      let session: Session | null;
      try {
        session = await activeSession(tokenHash);
      } catch {
        unavailable(reply);
        return;
      }
      if (!session) { unauthorized(reply); return; }
      if (session.user.must_change_password && !options.allowPasswordChange) {
        reply.code(403).send(errorBody('password_change_required', 'change your password to continue'));
        return;
      }
      if (ROLE_ORDER[session.user.role] < ROLE_ORDER[minRole]) {
        reply.code(403).send(errorBody('forbidden', 'account cannot perform this action'));
        return;
      }
      if (options.write && !checkOrigin(req, reply)) return;
      sessions.set(req, { ...session, tokenHash });
    };
  }

  const session = (req: FastifyRequest): AuthenticatedSession => sessions.get(req)!;

  async function authOperation<T>(reply: FastifyReply, operation: () => Promise<T>): Promise<T | FastifyReply> {
    try {
      return await operation();
    } catch (err) {
      if (err instanceof AuthBusyError) return limited(reply, 1);
      if (err instanceof AuthConflictError) return reply.code(409).send(errorBody('account_conflict', err.message));
      log.warn('account operation failed');
      return unavailable(reply);
    }
  }

  function register(app: FastifyInstance): void {
    const readAccount = protect('viewer', { allowPasswordChange: true });
    const writeAccount = protect('viewer', { write: true, allowPasswordChange: true });
    const adminRead = protect('admin');
    const adminWrite = protect('admin', { write: true });

    app.get('/api/auth/session', { onRequest: readAccount }, async (req) => ({ user: session(req).user }));

    app.post('/api/auth/login', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!checkOrigin(req, reply)) return reply;
      const parsed = loginBody.safeParse(req.body);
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
    });

    app.post('/api/auth/logout', async (req, reply) => {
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
    });

    app.post('/api/auth/password', { onRequest: writeAccount }, async (req, reply) => {
      const parsed = changeBody.safeParse(req.body);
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
    });

    app.get('/api/users', { onRequest: adminRead }, async (_req, reply) =>
      authOperation(reply, async () => ({ users: await store.listUsers() })));

    app.post('/api/users', { onRequest: adminWrite }, async (req, reply) => {
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      return authOperation(reply, async () => {
        const data = parsed.data;
        const user = await store.createUser(data.username, data.role, await hashPassword(data.password));
        log.info({ user_id: session(req).user.id, target_user_id: user.id, role: user.role }, 'account created');
        return reply.code(201).send({ user });
      });
    });

    app.patch<{ Params: { id: string } }>('/api/users/:id', { onRequest: adminWrite }, async (req, reply) => {
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      if (!z.string().uuid().safeParse(req.params.id).success) return notFound(reply);
      return authOperation(reply, async () => {
        const user = await store.updateUser(req.params.id, parsed.data);
        if (!user) return notFound(reply);
        disconnect({ userId: user.id });
        log.info({ user_id: session(req).user.id, target_user_id: user.id, role: user.role, disabled: user.disabled }, 'account updated');
        return { user };
      });
    });

    app.post<{ Params: { id: string } }>('/api/users/:id/password', { onRequest: adminWrite }, async (req, reply) => {
      const parsed = resetBody.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      if (!z.string().uuid().safeParse(req.params.id).success) return notFound(reply);
      return authOperation(reply, async () => {
        const user = await store.resetPassword(req.params.id, await hashPassword(parsed.data.password));
        if (!user) return notFound(reply);
        disconnect({ userId: user.id });
        log.info({ user_id: session(req).user.id, target_user_id: user.id }, 'account password reset');
        return { user };
      });
    });
  }

  return { activeSession, protect, session, register };
}
