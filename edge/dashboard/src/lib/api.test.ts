import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const events = new EventTarget();
vi.stubGlobal('window', Object.assign(events, { localStorage: { removeItem: vi.fn() } }));
const { api, ApiError, nextSession } = await import('./api.js');

afterEach(() => { vi.unstubAllGlobals(); vi.stubGlobal('window', events); });
beforeEach(() => { nextSession(); });

describe('account API', () => {
  it('sends login credentials without bearer authorization', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ user: { id: '1' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await api.login('alice', 'secret');
    const [path, options] = fetchMock.mock.calls[0]!;
    expect(path).toBe('/api/auth/login');
    expect(JSON.parse(options.body)).toEqual({ username: 'alice', password: 'secret' });
    expect(options.headers.has('Authorization')).toBe(false);
  });

  it('signals session loss for current authenticated requests only', async () => {
    let respond!: (value: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>(resolve => { respond = resolve; })));
    const lost = vi.fn();
    events.addEventListener('session-lost', lost);
    const stale = api.status().catch(e => e);
    nextSession();
    respond(new Response('{}', { status: 401 }));
    expect(await stale).toBeInstanceOf(ApiError);
    expect(lost).not.toHaveBeenCalled();
    const current = api.status().catch(e => e);
    respond(new Response('{}', { status: 401 }));
    await current;
    expect(lost).toHaveBeenCalledTimes(1);
    events.removeEventListener('session-lost', lost);
  });
});
