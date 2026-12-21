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
  allowedOrigins?: readonly string[];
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

export function matchesOriginPattern(origin: string, pattern: string): boolean {
  if (pattern === origin) return true;
  if (!pattern.startsWith('https://*.')) return false;
  try {
    const rest = pattern.slice('https://*.'.length);
    const pUrl = new URL(`https://${rest}`);
    const oUrl = new URL(origin);
    if (oUrl.origin !== origin || oUrl.protocol !== 'https:' || oUrl.port !== pUrl.port) return false;
    const suffix = `.${pUrl.hostname}`;
    return oUrl.hostname.endsWith(suffix) && oUrl.hostname.length > suffix.length;
  } catch {
    return false;
  }
}

export function createAuthContext({ store, publicOrigin, allowedOrigins, log, now, disconnect }: AuthOptions) {
  const origins = [publicOrigin, ...(allowedOrigins ?? [])];
  const defaultSecure = new URL(publicOrigin).protocol === 'https:';
  const hasHttpOrigin = origins.some((o) => o.startsWith('http://'));
  const sessions = new WeakMap<FastifyRequest, AuthenticatedSession>();
  const ipLimits = new LruMap<TokenBucket>(512);
  const userLimits = new LruMap<TokenBucket>(512);
  const globalLimit = new TokenBucket(12, 3_000, now);

  function isSecureRequest(req: FastifyRequest): boolean {
    if (req.protocol === 'https') return true;
    const origin = req.headers.origin;
    if (typeof origin === 'string') {
      if (origin.startsWith('https://')) return true;
      if (origin.startsWith('http://')) return false;
    }
    return defaultSecure && !hasHttpOrigin;
  }

  function cookieFor(req: FastifyRequest): { name: string; flags: string } {
    const secure = isSecureRequest(req);
    return {
      name: secure ? '__Host-greenhouse_session' : 'greenhouse_session',
      flags: `Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`,
    };
  }

  function readToken(req: FastifyRequest): string | null {
    const { name } = cookieFor(req);
    const values = (req.headers.cookie ?? '').split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${name}=`));
    if (values.length !== 1) return null;
    const token = values[0]!.slice(name.length + 1);
    return tokenPattern.test(token) ? hashToken(token) : null;
  }

  function setCookie(req: FastifyRequest, reply: FastifyReply, token: string, maxAgeS: number): void {
    const { name, flags } = cookieFor(req);
    reply.header('Set-Cookie', `${name}=${token}; Max-Age=${maxAgeS}; ${flags}`);
  }

  function clearCookie(req: FastifyRequest, reply: FastifyReply): void {
    const { name, flags } = cookieFor(req);
    reply.header('Set-Cookie', `${name}=; Max-Age=0; ${flags}`);
  }

  function checkOrigin(req: FastifyRequest, reply: FastifyReply): boolean {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origins.some((p) => matchesOriginPattern(origin, p))) return true;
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

  return { store, now, disconnect, log, cookieFor, hashToken, readToken, setCookie, clearCookie, checkOrigin, unauthorized, invalid, notFound, checkLimits, activeSession, protect, session, authOperation };
}
