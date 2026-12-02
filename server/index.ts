import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { config } from './config.ts';
import './db.ts';
import { HttpError, claudeBotUser, resolveUser } from './auth.ts';
import authRoutes from './routes/auth.ts';
import projectRoutes from './routes/projects.ts';
import issueRoutes from './routes/issues.ts';
import extraRoutes from './routes/extras.ts';
import claudeRoutes from './routes/claude.ts';
import slackRoutes from './routes/slack.ts';
import importRoutes from './routes/import.ts';
import googleRoutes from './routes/google.ts';
import mcpRoutes from './routes/mcp.ts';
import forgejoRoutes, { FORGEJO_PAGE_ROUTES } from './routes/forgejo.ts';
import seatRoutes from './routes/seats.ts';
import { startSlackNotifier } from './services/slack.ts';
import { startRunner } from './services/runner.ts';
import { startHousekeeping, startWebhooks } from './services/webhooks.ts';
import { startWeeklySummary } from './services/weeklySummary.ts';
import { forgejoPublicOrigin, startForgejoSync } from './services/forgejo.ts';
import { endAllSeatSetups } from './services/seats.ts';

export async function buildApp() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 5 * 1024 * 1024, trustProxy: true });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1 } });

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    req.user = req.url.startsWith('/api/') ? resolveUser(req) : null;
  });

  // Cookie-authenticated mutations must come from our own origin (CSRF guard).
  app.addHook('onRequest', async (req, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.url.startsWith('/api/') || req.url.startsWith('/api/slack/')) return;
    if (req.headers.authorization?.startsWith('Bearer ')) return;
    const origin = req.headers.origin;
    if (!origin) return;
    let host: string | null = null;
    try {
      host = new URL(origin).host;
    } catch {}
    if (host === req.headers.host) return;
    // Forgejo's pages may call their few routes (the session cookie is same-site, so it comes along).
    if (FORGEJO_PAGE_ROUTES.includes(req.url.split('?')[0]) && origin === forgejoPublicOrigin()) return;
    return reply.code(403).send({ error: 'Cross-origin request blocked' });
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof ZodError) return reply.code(400).send({ error: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    req.log.error(err);
    return reply.code(500).send({ error: 'Internal server error' });
  });

  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes);
  await app.register(projectRoutes);
  await app.register(issueRoutes);
  await app.register(extraRoutes);
  await app.register(claudeRoutes);
  await app.register(slackRoutes);
  await app.register(importRoutes);
  await app.register(googleRoutes);
  await app.register(mcpRoutes);
  await app.register(forgejoRoutes);
  await app.register(seatRoutes);

  // Serve the built SPA (npm run build → dist/web) with client-side routing fallback.
  const webDir = path.resolve('dist/web');
  if (fs.existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.type('text/html').sendFile('index.html');
    });
  }
  return app;
}

if (import.meta.main) {
  const app = await buildApp();
  claudeBotUser();
  startSlackNotifier();
  startWebhooks();
  startHousekeeping();
  startWeeklySummary();
  startRunner();
  startForgejoSync();
  await app.listen({ port: config.port, host: config.host });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      endAllSeatSetups();
      app.close().then(() => process.exit(0));
    });
  }
}
