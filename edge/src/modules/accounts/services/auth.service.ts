import type { FastifyReply,FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { tryWithin } from '../../../infrastructure/deadline.js';
import { errorBody } from '../../../infrastructure/http/errors.js';
import { LruMap } from '../../../infrastructure/lru-map.js';
import { TokenBucket } from '../../../infrastructure/http/rate-limit.js';
import type { Logger } from '../../../infrastructure/logger.js';
import { AuthConflictError,type AuthStore,type Role,type Session } from '../repositories/account.repository.js';
import { AuthBusyError } from './password.service.js';

const ROLE_ORDER: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
const AUTH_TIMEOUT_MS = 1_500;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export interface AuthOptions {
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

export function createAuthContext({ store, publicOrigin, log, now, disconnect }: AuthOptions) {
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

  return { store, now, disconnect, log, cookieName, cookieFlags, hashToken, readToken, clearCookie, checkOrigin, unauthorized, invalid, notFound, checkLimits, activeSession, protect, session, authOperation };
}
