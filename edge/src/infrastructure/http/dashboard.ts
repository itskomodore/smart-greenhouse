import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { Logger } from '../logger.js';
import { errorBody } from './errors.js';

/** Register dashboard assets and the SPA fallback without changing API routing. */
export async function registerDashboard(app: FastifyInstance, directory: string, log: Logger): Promise<void> {
  const dashboardDir = resolve(directory);
  const indexPath = join(dashboardDir, 'index.html');
  const classicIndex = join(dashboardDir, 'classic', 'index.html');
  if (existsSync(dashboardDir)) {
    await app.register(fastifyStatic, {
      root: dashboardDir,
      prefix: '/',
      index: ['index.html'],
      cacheControl: false, // Cache-Control is set per file below
      setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', cacheControlFor(filePath));
      },
    });
  } else {
    log.warn({ dashboardDir }, 'dashboard directory missing; serving API only');
  }

  app.setNotFoundHandler(async (req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    const isClientRoute = req.method === 'GET' && path !== '/api' && !path.startsWith('/api/') && extname(path) === '';
    const isClassic = path === '/classic' || path.startsWith('/classic/');
    const entry = isClassic && existsSync(classicIndex) ? classicIndex : indexPath;
    if (isClientRoute && existsSync(entry)) {
      const html = await readFile(entry);
      return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(html);
    }
    return reply.code(404).send(errorBody('not_found', 'no such route'));
  });
}

/** Hashed assets are immutable; index.html and everything else revalidates. */
export function cacheControlFor(filePath: string): string {
  const p = filePath.replace(/\\/g, '/');
  if (p.endsWith('.html')) return 'no-cache';
  if (p.includes('/assets/')) return 'public, max-age=31536000, immutable';
  return 'no-cache';
}
