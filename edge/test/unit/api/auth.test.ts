import { afterEach, describe, expect, it } from 'vitest';
import { authHeader, buildHarness, roleHeader, TEST_ORIGIN, T0, type Harness } from '../../support/api/test-support.js';

const harnesses: Harness[] = [];
const initialPassword = 'f7h2m';
const newPassword = 'x'.repeat(128);

async function setup(): Promise<Harness> {
  const h = await buildHarness();
  harnesses.push(h);
  return h;
}

afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.api.close();
});

describe('local account API', () => {
  it.each(['viewer', 'operator', 'admin'] as const)('enforces the permissions of %s on Edge', async (role) => {
    const { api, controller } = await setup();
    const headers = roleHeader(role);
    for (const url of ['/api/status', '/api/latest', '/api/events', '/api/irrigation/advice', '/api/settings']) {
      expect((await api.app.inject({ method: 'GET', url, headers })).statusCode).toBe(200);
    }
    const pump = await api.app.inject({ method: 'POST', url: '/api/pump', headers, payload: { cmd: 'off' } });
    expect(pump.statusCode).toBe(role === 'viewer' ? 403 : 202);
    expect(controller.requests).toHaveLength(role === 'viewer' ? 0 : 1);
    const settings = await api.app.inject({ method: 'PUT', url: '/api/settings', headers, payload: { auto_enabled: false } });
    expect(settings.statusCode).toBe(role === 'admin' ? 200 : 403);
    const calibrate = await api.app.inject({ method: 'POST', url: '/api/calibrate/dry', headers });
    expect(calibrate.statusCode).toBe(role === 'admin' ? 409 : 403); // No reading for the admin to use.
    const users = await api.app.inject({ method: 'GET', url: '/api/users', headers });
    expect(users.statusCode).toBe(role === 'admin' ? 200 : 403);
  });

  it('rejects a missing or mismatched Origin before controller dispatch', async () => {
    const { api, controller } = await setup();
    for (const origin of [undefined, 'null', 'https://other.test']) {
      const response = await api.app.inject({
        method: 'POST', url: '/api/pump',
        headers: origin === undefined ? { cookie: authHeader.cookie } : { ...authHeader, origin },
        payload: { cmd: 'off' },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error).toBe('invalid_origin');
    }
    expect(controller.requests).toHaveLength(0);
    const login = await api.app.inject({
      method: 'POST', url: '/api/auth/login', headers: { origin: 'https://other.test' },
      payload: { username: 'viewer', password: initialPassword },
    });
    expect(login.statusCode).toBe(403);
  });

  it('creates a temporary-password account, rotates its credentials, and logs it out', async () => {
    const { api, authStore } = await setup();
    const create = await api.app.inject({
      method: 'POST', url: '/api/users', headers: authHeader,
      payload: { username: 'NewViewer', role: 'viewer', password: initialPassword },
    });
    expect(create.statusCode).toBe(201);
    expect(create.json().user).toMatchObject({ username: 'newviewer', role: 'viewer', must_change_password: true });
    expect(JSON.stringify(create.json())).not.toContain(initialPassword);
    expect(authStore.credentials.get('newviewer')?.passwordHash).toMatch(/^scrypt\$/);

    const login = (password: string) => api.app.inject({
      method: 'POST', url: '/api/auth/login', headers: { origin: TEST_ORIGIN },
      payload: { username: 'newviewer', password },
    });
    const initial = await login(initialPassword);
    expect(initial.statusCode).toBe(200);
    const setCookie = initial.headers['set-cookie'];
    expect(setCookie).toEqual(expect.stringContaining('; HttpOnly; SameSite=Strict; Secure'));
    expect(initial.json().user.must_change_password).toBe(true);
    const firstCookie = String(setCookie).split(';')[0];
    const headers = { cookie: firstCookie, origin: TEST_ORIGIN };

    const blocked = await api.app.inject({ method: 'GET', url: '/api/latest', headers });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe('password_change_required');
    const changed = await api.app.inject({
      method: 'POST', url: '/api/auth/password', headers,
      payload: { current_password: initialPassword, new_password: newPassword },
    });
    expect(changed.statusCode).toBe(200);
    expect((await api.app.inject({ url: '/api/auth/session', headers })).statusCode).toBe(401);
    expect((await login(initialPassword)).statusCode).toBe(401);

    const next = await login(newPassword);
    expect(next.statusCode).toBe(200);
    expect(next.json().user.must_change_password).toBe(false);
    const nextHeaders = { cookie: String(next.headers['set-cookie']).split(';')[0], origin: TEST_ORIGIN };
    expect((await api.app.inject({ url: '/api/latest', headers: nextHeaders })).statusCode).toBe(200);
    const loggedOut = await api.app.inject({ method: 'POST', url: '/api/auth/logout', headers: nextHeaders });
    expect(loggedOut.statusCode).toBe(200);
    expect(loggedOut.headers['set-cookie']).toEqual(expect.stringContaining('Max-Age=0'));
    expect((await api.app.inject({ url: '/api/latest', headers: nextHeaders })).statusCode).toBe(401);
  });

  it.each([4, 129])('rejects a password of %i characters', async (length) => {
    const { api } = await setup();
    const response = await api.app.inject({
      method: 'POST', url: '/api/users', headers: authHeader,
      payload: { username: 'newviewer', role: 'viewer', password: 'x'.repeat(length) },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects invalid credentials and throttles repeated attempts per account', async () => {
    const { api } = await setup();
    for (let attempt = 0; attempt < 6; attempt++) {
      const response = await api.app.inject({
        method: 'POST', url: '/api/auth/login', headers: { origin: TEST_ORIGIN },
        payload: { username: 'absent', password: initialPassword },
      });
      expect(response.statusCode).toBe(attempt < 5 ? 401 : 429);
      if (attempt === 5) expect(response.headers['retry-after']).toBeDefined();
    }
  });

  it('rejects an expired session and fails closed during account database outages', async () => {
    const { api, authStore, clock } = await setup();
    clock.t = T0 + 8 * 60 * 60_000;
    const expired = await api.app.inject({ url: '/api/latest', headers: authHeader });
    expect(expired.statusCode).toBe(401);
    authStore.down = true;
    const outage = await api.app.inject({ url: '/api/status', headers: authHeader });
    expect(outage.statusCode).toBe(503);
    expect((await api.app.inject({ url: '/healthz' })).statusCode).toBe(200);
  });
});
