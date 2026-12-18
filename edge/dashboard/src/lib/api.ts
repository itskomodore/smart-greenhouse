import type {
  CalibrateResult,
  IrrigationEvent,
  IrrigationAdvice,
  Latest,
  PumpAccepted,
  Reading,
  Settings,
  Status,
} from '../types.js';
import { log } from './log.js';
import { adviceSchema, calibrationResponseSchema, errorResponseSchema, eventsResponseSchema, latestSchema, okResponseSchema, pumpResponseSchema, readingsResponseSchema, settingsResponseSchema, statusSchema, userResponseSchema, usersResponseSchema } from '../../../src/contracts/runtime-http.js';
import type { ZodTypeAny } from 'zod';
import { loginSchema, changePasswordSchema, createUserSchema, updateUserSchema, resetPasswordSchema } from '../../../src/contracts/accounts.js';
import { EventsQuerySchema, PumpBodySchema, PumpQuerySchema } from '../../../src/contracts/irrigation.validation.js';
import { SettingsPatchSchema } from '../../../src/contracts/settings.validation.js';
import { ReadingsQuerySchema } from '../../../src/contracts/sensor-http.validation.js';
import { plantChangeSchema, plantSuggestionRequestSchema, plantSuggestionSchema, plantProfileResponseSchema, plantOptionsResponseSchema } from '../../../src/contracts/plant.js';
import type { PlantProfile, PlantChange } from '../../../src/contracts/plant.js';
import { z } from 'zod';

function requestSchema(path: string, method = 'GET'): ZodTypeAny | undefined {
  const route = path.split('?')[0];
  if (route === '/api/auth/login') return loginSchema;
  if (route === '/api/auth/password') return changePasswordSchema;
  if (route === '/api/users' && method === 'POST') return createUserSchema;
  if (route?.startsWith('/api/users/') && method === 'PATCH') return updateUserSchema;
  if (route?.startsWith('/api/users/') && route.endsWith('/password')) return resetPasswordSchema;
  if (route === '/api/settings' && method === 'PUT') return SettingsPatchSchema;
  if (route === '/api/pump' && method === 'POST') return PumpBodySchema;
  if (route === '/api/plant-profile' && method === 'PUT') return plantChangeSchema;
  if (route === '/api/plant-profile/config-suggestion') return plantSuggestionRequestSchema;
  return undefined;
}

function querySchema(path: string): ZodTypeAny | undefined {
  const route = path.split('?')[0];
  if (route === '/api/readings') return ReadingsQuerySchema;
  if (route === '/api/events') return EventsQuerySchema;
  if (route === '/api/pump') return PumpQuerySchema;
  return undefined;
}

function responseSchema(path: string, method = 'GET'): ZodTypeAny | undefined {
  const route = path.split('?')[0];
  if (route === '/api/auth/session' || route === '/api/auth/login') return userResponseSchema;
  if (route === '/api/auth/logout' || route === '/api/auth/password') return okResponseSchema;
  if (route === '/api/users') return method === 'GET' ? usersResponseSchema : userResponseSchema;
  if (route?.startsWith('/api/users/')) return userResponseSchema;
  if (route === '/api/status') return statusSchema;
  if (route === '/api/irrigation/advice') return adviceSchema;
  if (route === '/api/latest') return latestSchema;
  if (route === '/api/readings') return readingsResponseSchema;
  if (route === '/api/events') return eventsResponseSchema;
  if (route === '/api/settings') return settingsResponseSchema;
  if (route === '/api/pump') return pumpResponseSchema;
  if (route?.startsWith('/api/calibrate/')) return calibrationResponseSchema;
  if (route === '/api/plant-profile') return plantProfileResponseSchema;
  if (route === '/api/plant-profile/config-options') return plantOptionsResponseSchema;
  if (route === '/api/plant-profile/config-suggestion') return plantSuggestionSchema.extend({ settings_version: z.string().length(64) });
  return undefined;
}

export class ApiError extends Error {
  readonly status: number;
  /** Machine code: 409 pump codes (manual_pending, run_active, pump_on, daily_cap_reached) or API error code. */
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

import type { Role, User, UserResponse, UsersResponse, OkResponse, LoginRequest, ChangePasswordRequest, CreateUserRequest, UpdateUserRequest, ResetPasswordRequest } from '../../../src/contracts/accounts.js';
export type { Role, User } from '../../../src/contracts/accounts.js';
let generation = 0;
export function nextSession(): void { generation++; }
try { window.localStorage.removeItem('greenhouse.apiToken'); } catch { /* storage unavailable */ }

async function parseError(res: Response): Promise<ApiError> {
  let code = `http_${res.status}`;
  let message = res.statusText || `HTTP ${res.status}`;
  try {
    const parsed = errorResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      const body = parsed.data;
      code = typeof body.code === 'string' ? body.code : body.error;
      message = body.message;
    }
  } catch {
    /* non-JSON error body */
  }
  return new ApiError(res.status, code, message);
}

interface RequestOpts extends RequestInit {
  /** Client-side wait limit. Aborting only stops waiting; the server action is not cancelled. */
  timeoutMs?: number;
}

async function request<T>(path: string, init: RequestOpts = {}): Promise<T> {
  const { timeoutMs, ...rest } = init;
  const requestGeneration = generation;
  const headers = new Headers(rest.headers);
  if (rest.body !== undefined) headers.set('Content-Type', 'application/json');
  const ctrl = new AbortController();
  const timer = timeoutMs ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    let res: Response;
    try {
      const schema = requestSchema(path, rest.method);
      if (schema && (typeof rest.body !== 'string' || !schema.safeParse(JSON.parse(rest.body)).success)) {
        throw new ApiError(0, 'invalid_request', 'Request does not match the edge contract');
      }
      const query = querySchema(path);
      if (query && !query.safeParse(Object.fromEntries(new URLSearchParams(path.split('?')[1] ?? ''))).success) {
        throw new ApiError(0, 'invalid_request', 'Query does not match the edge contract');
      }
      res = await fetch(path, { ...rest, headers, cache: 'no-store', signal: ctrl.signal });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (ctrl.signal.aborted) throw new ApiError(0, 'timeout', 'No answer in time. Check status before retrying.');
      log.warn({ path, err: String(err) }, 'network error');
      throw new ApiError(0, 'network', 'Cannot reach the edge service');
    }
    if (!res.ok) {
      const error = await parseError(res);
      const authLost = res.status === 401 || error.code === 'password_change_required' || error.code === 'auth_unavailable';
      const sessionProbe = path === '/api/auth/login' || path === '/api/auth/session';
      if (authLost && requestGeneration === generation && !sessionProbe) {
        window.dispatchEvent(new Event('session-lost'));
      }
      throw error;
    }
    const body: unknown = await res.json();
    const schema = responseSchema(path, rest.method);
    if (schema && !schema.safeParse(body).success) {
      throw new ApiError(res.status, 'invalid_response', 'Edge returned an invalid response');
    }
    return body as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (ctrl.signal.aborted) throw new ApiError(0, 'timeout', 'No answer in time. Check status before retrying.');
    throw new ApiError(0, 'network', 'Response could not be read');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const api = {
  plantProfile: () => request<z.infer<typeof plantProfileResponseSchema>>('/api/plant-profile'),
  plantOptions: () => request<z.infer<typeof plantOptionsResponseSchema>>('/api/plant-profile/config-options'),
  plantSuggestion: (profile: PlantProfile, settings_version: string) => request<z.infer<typeof plantSuggestionSchema> & { settings_version: string }>('/api/plant-profile/config-suggestion', { method: 'POST', body: JSON.stringify({ profile, settings_version }), timeoutMs: 25000 }),
  changePlant: (body: PlantChange) => request<z.infer<typeof plantProfileResponseSchema>>('/api/plant-profile', { method: 'PUT', body: JSON.stringify(body) }),
  session: () => request<UserResponse>('/api/auth/session'),
  login: (username: string, password: string) => request<UserResponse>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password } satisfies LoginRequest) }),
  logout: () => request<OkResponse>('/api/auth/logout', { method: 'POST' }),
  password: (current_password: string, new_password: string) => request<OkResponse>('/api/auth/password', { method: 'POST', body: JSON.stringify({ current_password, new_password } satisfies ChangePasswordRequest) }),
  users: () => request<UsersResponse>('/api/users'),
  createUser: (username: string, role: Role, password: string) => request<UserResponse>('/api/users', { method: 'POST', body: JSON.stringify({ username, role, password } satisfies CreateUserRequest) }),
  updateUser: (id: string, patch: { role?: Role; disabled?: boolean }) => request<UserResponse>(`/api/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch satisfies UpdateUserRequest) }),
  resetPassword: (id: string, password: string) => request<UserResponse>(`/api/users/${encodeURIComponent(id)}/password`, { method: 'POST', body: JSON.stringify({ password } satisfies ResetPasswordRequest) }),
  status: () => request<Status>('/api/status'),
  irrigationAdvice: () => request<IrrigationAdvice>('/api/irrigation/advice', { timeoutMs: 8000 }),
  latest: () => request<Latest>('/api/latest'),
  readings: (q: { from: string; to: string; limit?: number; node_id?: string }) => {
    const p = new URLSearchParams({ from: q.from, to: q.to, limit: String(q.limit ?? 1000) });
    if (q.node_id) p.set('node_id', q.node_id);
    return request<{ readings: Reading[] }>(`/api/readings?${p.toString()}`);
  },
  events: (limit = 10) => request<{ events: IrrigationEvent[] }>(`/api/events?limit=${limit}`),
  settings: () => request<Settings>('/api/settings'),
  putSettings: (patch: Partial<Settings>) =>
    request<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  /**
   * POST /api/pump with `?wait_ms`. 200 = settled (acked/failed/expired), 202 = still pending.
   * `id` is the idempotency key: reuse it on retry.
   */
  pump: (
    body: { cmd: 'on'; duration_s: number } | { cmd: 'off' },
    id: string,
    opts: { waitMs?: number; timeoutMs?: number } = {},
  ) =>
    request<PumpAccepted>(`/api/pump?wait_ms=${opts.waitMs ?? 4000}`, {
      method: 'POST',
      body: JSON.stringify({ ...body, id }),
      timeoutMs: opts.timeoutMs ?? 8000,
    }),
  calibrate: (which: 'dry' | 'wet') =>
    request<CalibrateResult>(`/api/calibrate/${which}`, { method: 'POST', body: '{}' }),
};

/** RFC 4122 v4 id; works on non-secure LAN origins where crypto.randomUUID is missing. */
export function uuid4(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
