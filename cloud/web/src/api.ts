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

export interface EdgeAlarm {
  code: string;
  message: string;
  since: string;
  severity: 'warn' | 'critical';
}

export interface EdgeStatusSnapshot {
  pump: 'unknown' | 'on' | 'off';
  db: boolean;
  auto: boolean;
  low: number;
  high: number;
  stale_s: number;
  alarms: EdgeAlarm[];
}

export interface NodeSample {
  node_id: string;
  ts: string;
  t: number | null;
  rh: number | null;
  soil_pct: number | null;
  light_pct: number | null;
  soil_raw: number | null;
  light_raw: number | null;
}

export interface EdgeOverview {
  id: string;
  name: string;
  last_sync: string | null;
  online: boolean;
  status: EdgeStatusSnapshot | null;
  nodes: NodeSample[];
}

export interface SeriesPoint {
  ts: string;
  soil_pct: number | null;
  t: number | null;
  rh: number | null;
  light_pct: number | null;
}

export interface WateringRow {
  session_id: number;
  ts_start: string;
  ts_end: string | null;
  trigger_type: 'auto' | 'manual';
  result: 'running' | 'completed' | 'failed' | 'stopped' | 'aborted';
  reason: string;
}

export interface AlarmLogRow {
  code: string;
  since: string;
  message: string;
  severity: 'warn' | 'critical';
  cleared_at: string | null;
}

export interface SiteStats extends Omit<SeriesPoint, 'ts'> {
  edge_id: string;
  samples: number;
  runs: number;
  alerts: number;
}

export interface HistoryResponse {
  runs: { ts: string; n: number }[];
  readings: SeriesPoint[];
  watering: WateringRow[];
  alerts: AlarmLogRow[];
  now: number;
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

export type MetricKey = 'soil_pct' | 't' | 'rh' | 'light_pct';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    signal: AbortSignal.timeout(10_000),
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
  edges: () => request<{ now: number; edges: EdgeOverview[] }>('/api/edges'),
  provisionEdge: (id: string, name: string) =>
    request<{ edge: { id: string; name: string }; api_key: string }>('/api/edges', {
      method: 'POST',
      body: JSON.stringify({ id, name }),
    }),
  deleteEdge: (edgeId: string) =>
    request<{ ok: boolean }>(`/api/edges/${encodeURIComponent(edgeId)}`, { method: 'DELETE' }),
  analytics: (hours: number) => request<{ sites: SiteStats[] }>(`/api/analytics?hours=${hours}`),
  history: (edgeId: string, node: string, hours: number) =>
    request<HistoryResponse>(
      `/api/edges/${encodeURIComponent(edgeId)}/history?node=${encodeURIComponent(node)}&hours=${hours}`,
    ),
};
