export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
}

export interface AdminUser extends AuthUser {
  disabled: boolean;
  created_at?: string;
  edges_count: number;
}

export interface EdgeSummary {
  id: string;
  name: string;
  online: boolean;
  last_seen_at: string | null;
  pump_state: 'on' | 'off' | 'unknown';
  db_up: boolean | null;
  active_alarms_count: number;
}

export interface Reading {
  node_id: string;
  ts: string;
  t: number;
  rh: number;
  light_raw: number;
  soil_raw: number;
  soil_pct: number;
  light_pct: number;
}

export interface Alarm {
  code: string;
  severity: 'warn' | 'critical';
  message: string;
  since: string;
}

export interface IrrigationEvent {
  id: number;
  ts_start: string;
  ts_end: string | null;
  trigger: 'auto' | 'manual';
  reason: string;
  result: 'running' | 'completed' | 'stopped' | 'failed' | 'aborted';
}

export interface PlantProfile {
  name: string;
  growth_stage?: string;
  soil_type?: string;
  notes?: string;
}

export interface EdgeStatus {
  edge: Omit<EdgeSummary, 'active_alarms_count'>;
  latest_reading: Reading | null;
  active_alarms: Alarm[];
  settings: Record<string, unknown> | null;
  plant_profile: PlantProfile | null;
}

export interface AppSettings {
  telegram_enabled: boolean;
  telegram_chat_id: string;
  telegram_bot_token_configured: boolean;
  offline_threshold_min: number;
}

export interface AppSettingsPatch {
  telegram_enabled?: boolean;
  telegram_bot_token?: string;
  telegram_chat_id?: string;
  offline_threshold_min?: number;
}

export type TimeRange = '24h' | '7d' | '30d';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null) as { message?: string } | null;
    const err = new Error(data?.message ?? `Request failed (${res.status})`);
    Object.assign(err, { status: res.status });
    throw err;
  }
  return res.json() as Promise<T>;
}

export const cloudApi = {
  session: () =>
    request<{ setup_required: boolean; authenticated: boolean; user: AuthUser | null }>('/api/auth/session'),
  setup: (username: string, password: string) =>
    request<{ authenticated: boolean; user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  login: (username: string, password: string) =>
    request<{ authenticated: boolean; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ authenticated: boolean }>('/api/auth/logout', { method: 'POST' }),
  getSettings: () => request<AppSettings>('/api/settings'),
  updateSettings: (patch: AppSettingsPatch) =>
    request<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  testTelegram: () => request<{ ok: boolean }>('/api/settings/telegram-test', { method: 'POST' }),
  changePassword: (current_password: string, new_password: string) =>
    request<{ ok: boolean }>('/api/settings/password', {
      method: 'PUT',
      body: JSON.stringify({ current_password, new_password }),
    }),
  users: () => request<{ users: AdminUser[] }>('/api/users'),
  createUser: (username: string, password: string, role: 'admin' | 'user') =>
    request<{ user: AdminUser }>('/api/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role }),
    }),
  updateUser: (userId: string, patch: { disabled?: boolean; password?: string }) =>
    request<{ user: Omit<AdminUser, 'edges_count'> }>(`/api/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteUser: (userId: string) =>
    request<{ ok: boolean }>(`/api/users/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
  edges: () => request<{ edges: EdgeSummary[] }>('/api/edges'),
  provisionEdge: (id: string, name: string) =>
    request<{ edge: { id: string; name: string }; api_key: string }>('/api/edges', {
      method: 'POST',
      body: JSON.stringify({ id, name }),
    }),
  deleteEdge: (edgeId: string) =>
    request<{ ok: boolean }>(`/api/edges/${encodeURIComponent(edgeId)}`, { method: 'DELETE' }),
  status: (edgeId: string) =>
    request<EdgeStatus>(`/api/edges/${encodeURIComponent(edgeId)}/status`),
  readings: (edgeId: string, range: TimeRange) =>
    request<{ range: TimeRange; readings: Reading[] }>(
      `/api/edges/${encodeURIComponent(edgeId)}/readings?range=${range}`,
    ),
  events: (edgeId: string, limit = 50) =>
    request<{ events: IrrigationEvent[] }>(
      `/api/edges/${encodeURIComponent(edgeId)}/events?limit=${limit}`,
    ),
};
