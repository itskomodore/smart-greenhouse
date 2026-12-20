import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSqlite, migrateSqlite } from '../../../src/infrastructure/database/sqlite.js';
import { createPlantRepository } from '../../../src/modules/plants/repositories/plant.repository.js';
import { buildHarness, roleHeader, T0 } from '../../support/api/test-support.js';

const profile = { name: 'Lettuce', growth_stage: 'seedling', soil_type: 'soil', notes: '' };
const disposers: (() => Promise<void>)[] = [];
afterEach(async () => { vi.unstubAllGlobals(); while (disposers.length) await disposers.pop()!(); });
async function setup(key?: string) {
  const db = openSqlite(':memory:'); migrateSqlite(db);
  const store = createPlantRepository(db);
  const h = await buildHarness({ plantStore: store, ...(key ? { openrouterApiKey: key } : {}) });
  disposers.push(async () => { await h.api.close(); db.close(); });
  return { ...h, store, db };
}
describe('plant configuration', () => {
  it.each(['viewer', 'operator', 'admin'] as const)('enforces %s permissions', async (role) => {
    const h = await setup(); const headers = roleHeader(role);
    const options = await h.api.app.inject({ url: '/api/plant-profile/config-options', headers });
    expect(options.statusCode).toBe(200);
    const version = options.json().settings_version;
    const change = await h.api.app.inject({ method: 'PUT', url: '/api/plant-profile', headers, payload: { profile, config_choice: 'current', settings_version: version } });
    expect(change.statusCode).toBe(role === 'admin' ? 200 : 403);
    const ai = await h.api.app.inject({ method: 'POST', url: '/api/plant-profile/config-suggestion', headers, payload: { profile, settings_version: version } });
    expect(ai.statusCode).toBe(role === 'admin' ? 409 : 403);
  });
  it('applies validated configuration atomically and rejects stale changes', async () => {
    const { api, store } = await setup(); const headers = roleHeader('admin');
    const state = store.state();
    const invalid = await api.app.inject({ method: 'PUT', url: '/api/plant-profile', headers, payload: { profile, settings_version: state.version, config_choice: 'custom', custom_config: { low_threshold: 80, high_threshold: 20, max_run_s: 60, daily_max_s: 600, min_interval_s: 100 } } });
    expect(invalid.statusCode).toBe(400); expect(store.state().profile).toBeNull();
    const config = { low_threshold: 25, high_threshold: 65, max_run_s: 40, daily_max_s: 400, min_interval_s: 500 };
    const payload = { profile, settings_version: state.version, config_choice: 'custom', custom_config: config };
    expect((await api.app.inject({ method: 'PUT', url: '/api/plant-profile', headers, payload })).statusCode).toBe(200);
    expect(store.state().settings).toMatchObject(config);
    expect((await api.app.inject({ method: 'PUT', url: '/api/plant-profile', headers, payload })).statusCode).toBe(409);
    const fresh = store.state();
    expect((await api.app.inject({ method: 'PUT', url: '/api/plant-profile', headers, payload: { profile, config_choice: 'default', settings_version: fresh.version } })).statusCode).toBe(200);
    expect(store.state().settings.low_threshold).toBe(30);
  });
  it('rejects invalid OpenRouter output and does not change settings', async () => {
    const h = await setup('test-key'); const before = h.store.state();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ suggested_patch: { max_run_s: 9999 }, reason: 'test', missing_information: [] }) } }] }), { status: 200 })));
    const result = await h.api.app.inject({ method: 'POST', url: '/api/plant-profile/config-suggestion', headers: roleHeader('admin'), payload: { profile, settings_version: before.version } });
    expect(result.statusCode).toBe(502); expect(h.store.state()).toEqual(before);
  });
  it('sends instructions separately from the garden context and accepts a valid suggestion', async () => {
    const h = await setup('test-key'); const before = h.store.state();
    const nowMs = T0;
    h.repo.rows.push(
      { node_id: 'node-a', ts: new Date(nowMs - 4 * 3_600_000).toISOString(), t: 22, rh: 55, light_raw: 900, soil_raw: 2100, soil_pct: 48, light_pct: 45 },
      { node_id: 'node-a', ts: new Date(nowMs - 2 * 3_600_000).toISOString(), t: 23, rh: 52, light_raw: 950, soil_raw: 2200, soil_pct: 44, light_pct: 50 },
      { node_id: 'node-a', ts: new Date(nowMs - 60_000).toISOString(), t: 24, rh: 50, light_raw: 1000, soil_raw: 2300, soil_pct: 40, light_pct: 55 },
    );
    h.repo.events.push({
      ts_start: new Date(nowMs - 5 * 3_600_000).toISOString(),
      ts_end: new Date(nowMs - 5 * 3_600_000 + 20_000).toISOString(),
      trigger: 'auto',
      reason: 'low soil',
      result: 'completed',
    });
    h.repo.alarms.push({
      code: 'sensor_stale',
      severity: 'warn',
      since: new Date(nowMs - 600_000).toISOString(),
      message: 'no readings',
    });
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ suggested_patch: {}, reason: 'Cần thêm thông tin', missing_information: ['Lưu lượng bơm'] }) } }] }), { status: 200 }));
    vi.stubGlobal('fetch', mockFetch);
    const result = await h.api.app.inject({ method: 'POST', url: '/api/plant-profile/config-suggestion', headers: roleHeader('admin'), payload: { profile, settings_version: before.version } });
    expect(result.statusCode).toBe(200);
    const responseJson = result.json();
    expect(responseJson.telemetry_summary.sample_count).toBe(3);
    expect(responseJson.telemetry_summary.watering.total_runs).toBe(1);
    const request = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(request[0]).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(new Headers(request[1].headers).get('Authorization')).toBe('Bearer test-key');
    const body = JSON.parse(String(request[1].body));
    expect(body.model).toBe('google/gemma-4-26b-a4b-it:free');
    expect(body.response_format).toBeUndefined();
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('soil_pct');
    expect(body.messages[0].content).toContain('telemetry_summary');
    expect(body.messages[1].role).toBe('user');
    const context = JSON.parse(body.messages[1].content);
    expect(context.profile).toEqual(profile);
    expect(context.telemetry_summary.sample_count).toBe(3);
    expect(context.telemetry_summary.watering.total_runs).toBe(1);
    expect(context.active_alarms).toHaveLength(1);
    expect(context.active_alarms[0].code).toBe('sensor_stale');
    expect(h.store.state()).toEqual(before);
  });
  it('parses fenced JSON and strips null fields from suggested_patch', async () => {
    const h = await setup('test-key'); const before = h.store.state();
    const content = '```json\n{"suggested_patch":{"low_threshold":25,"high_threshold":null},"reason":"ok","missing_information":[]}\n```';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })));
    const result = await h.api.app.inject({ method: 'POST', url: '/api/plant-profile/config-suggestion', headers: roleHeader('admin'), payload: { profile, settings_version: before.version } });
    expect(result.statusCode).toBe(200);
    expect(result.json().suggested_patch).toEqual({ low_threshold: 25 });
    expect(h.store.state()).toEqual(before);
  });
  it('tolerates prose around fenced JSON, extra keys, numeric strings/floats, and long reason', async () => {
    const h = await setup('test-key'); const before = h.store.state();
    const longReason = 'A'.repeat(2400);
    const content = `Here is the recommendation:\n\`\`\`json\n{"suggested_patch":{"low_threshold":"28","max_run_s":45.4,"min_interval_s":"1800.6"},"reason":"${longReason}","extra_note":"ignored"}\n\`\`\`\nHope this helps!`;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })));
    const result = await h.api.app.inject({ method: 'POST', url: '/api/plant-profile/config-suggestion', headers: roleHeader('admin'), payload: { profile, settings_version: before.version } });
    expect(result.statusCode).toBe(200);
    const body = result.json();
    expect(body.suggested_patch).toEqual({ low_threshold: 28, max_run_s: 45, min_interval_s: 1801 });
    expect(body.reason).toHaveLength(2000);
    expect(body.missing_information).toEqual([]);
    expect(h.store.state()).toEqual(before);
  });
  it('returns 429 rate_limited when OpenRouter responds with HTTP 429', async () => {
    const h = await setup('test-key'); const before = h.store.state();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limited', { status: 429 })));
    const result = await h.api.app.inject({ method: 'POST', url: '/api/plant-profile/config-suggestion', headers: roleHeader('admin'), payload: { profile, settings_version: before.version } });
    expect(result.statusCode).toBe(429);
    expect(result.json().error).toBe('rate_limited');
    expect(h.store.state()).toEqual(before);
  });
});
