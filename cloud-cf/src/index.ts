import { handleApi } from './api.js';
import { handleScheduled } from './cron.js';
import type { Env } from './env.js';
import { handleIngest } from './ingest.js';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/api/ingest' && request.method === 'POST') {
        return await handleIngest(request, env, ctx);
      }
      if (url.pathname === '/api/health') {
        return new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env);
      }
      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }
      return new Response('Not found', { status: 404 });
    } catch (err) {
      console.error(JSON.stringify({ msg: 'unhandled worker error', err: err instanceof Error ? err.message : String(err) }));
      return new Response(JSON.stringify({ error: 'internal_error', message: 'Internal server error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      handleScheduled(env).then((result) => {
        console.log(JSON.stringify({ msg: 'cron completed', ...result }));
      }).catch((err) => {
        console.error(JSON.stringify({ msg: 'cron failed', err: err instanceof Error ? err.message : String(err) }));
      }),
    );
  },
} satisfies ExportedHandler<Env>;
