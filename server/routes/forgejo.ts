import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { get } from '../db.ts';
import { HttpError, requireOrgAdmin, requireUser } from '../auth.ts';
import { redact } from '../services/git.ts';
import {
  createBranchForIssue,
  defaultBranchName,
  devLinksFor,
  forgejoConfigured,
  forgejoPublicOrigin,
  forgejoWebhookSecret,
  handleForgejoEvent,
  linkExistingBranch,
  listBranches,
  listRepos,
  refreshRepos,
  removeLink,
  syncForgejo,
  syncStatus,
  verifySignature,
} from '../services/forgejo.ts';
import { loadIssue } from './issues.ts';
import { reviewAgain, reviewPullAgain } from '../services/review.ts';
import { seatInfo, seatsEnabled } from '../services/seats.ts';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

/** Repository and branch names are for workspace members, not guests. */
function requireMember(req: Parameters<typeof requireUser>[0]) {
  const me = requireUser(req);
  if (me.role === 'guest') throw new HttpError(403, 'Not available to guests');
  return me;
}

/** Routes Forgejo's own pages call from the browser, with the viewer's Tasklane session (same site, other origin). */
export const FORGEJO_PAGE_ROUTES = ['/api/forgejo/pulls/review'];

function allowForgejoPage(req: FastifyRequest, reply: FastifyReply) {
  const origin = req.headers.origin;
  reply.header('Vary', 'Origin');
  if (!origin || origin !== forgejoPublicOrigin()) return;
  reply.header('Access-Control-Allow-Origin', origin);
  reply.header('Access-Control-Allow-Credentials', 'true');
  reply.header('Access-Control-Allow-Methods', 'POST');
  reply.header('Access-Control-Allow-Headers', 'content-type');
  reply.header('Access-Control-Max-Age', '600');
}

export default async function forgejoRoutes(app: FastifyInstance) {
  // Keep the exact bytes for the webhook signature (scoped to this plugin's routes).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch (e) {
      (e as any).statusCode = 400;
      done(e as Error, undefined);
    }
  });

  /**
   * Forgejo system webhook (Site administration → Integrations → System webhooks), content type JSON,
   * events: Create, Delete, Push, Pull request (+ synchronized). Signed with the shared secret.
   */
  app.post('/api/webhooks/forgejo', async (req, reply) => {
    if (!forgejoWebhookSecret()) throw new HttpError(503, 'Forgejo webhook secret is not configured');
    const sig = (req.headers['x-forgejo-signature'] ?? req.headers['x-gitea-signature']) as string | undefined;
    if (!verifySignature(req.rawBody ?? '', sig)) throw new HttpError(401, 'Invalid signature');
    const event = String(req.headers['x-forgejo-event'] ?? req.headers['x-gitea-event'] ?? '');
    try {
      return { ok: true, result: await handleForgejoEvent(event, req.body) };
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ ok: false, error: redact((e as Error).message) });
    }
  });

  // ---- Per issue ----
  app.get<{ Params: { key: string } }>('/api/issues/:key/development', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key);
    return {
      configured: forgejoConfigured(),
      default_repo: project.dev_repo,
      suggested_branch: defaultBranchName(issue),
      review_enabled: !!project.dev_claude_review,
      my_seat: { enabled: seatsEnabled(), linked: seatInfo(me.id).linked },
      ...devLinksFor(issue.id),
    };
  });

  app.post<{ Params: { key: string } }>('/api/issues/:key/development/branches', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key, 'member');
    const body = z.object({ repo: z.string().optional(), base: z.string().optional(), name: z.string().optional() }).parse(req.body ?? {});
    const repo = body.repo || project.dev_repo;
    if (!repo) throw new HttpError(400, 'Pick a repository (or set a default one in Project settings → Forgejo)');
    return createBranchForIssue(issue, { repo, base: body.base, name: body.name });
  });

  app.post<{ Params: { key: string } }>('/api/issues/:key/development/links', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const body = z.object({ repo: z.string().min(3), branch: z.string().min(1) }).parse(req.body);
    return linkExistingBranch(issue, body);
  });

  app.delete<{ Params: { key: string; id: string } }>('/api/issues/:key/development/links/:id', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    removeLink(issue, req.params.id);
    return { ok: true };
  });

  /** Review one of the issue's pull requests again, on the requester's own Claude seat. */
  app.post<{ Params: { key: string; id: string } }>('/api/issues/:key/development/links/:id/review', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    return reviewAgain(me, issue, req.params.id);
  });

  /** "Re-run review" on a Forgejo pull request page: review it again on the clicker's own Claude seat. */
  app.options('/api/forgejo/pulls/review', async (req, reply) => {
    allowForgejoPage(req, reply);
    return reply.code(204).send();
  });
  app.post('/api/forgejo/pulls/review', async (req, reply) => {
    allowForgejoPage(req, reply);
    const me = requireUser(req);
    const body = z.object({ repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/), number: z.coerce.number().int().positive() }).parse(req.body);
    return reviewPullAgain(me, body.repo, body.number);
  });

  // ---- Repositories and branches (for the pickers and MCP) ----
  app.get<{ Querystring: { q?: string } }>('/api/forgejo/repos', async (req) => {
    requireMember(req);
    if (forgejoConfigured() && !get('SELECT 1 FROM dev_repos LIMIT 1')) await refreshRepos();
    return listRepos(req.query.q);
  });

  app.get<{ Querystring: { repo?: string; q?: string } }>('/api/forgejo/branches', async (req) => {
    requireMember(req);
    if (!req.query.repo) throw new HttpError(400, 'repo is required');
    return listBranches(req.query.repo, req.query.q);
  });

  // ---- Admin ----
  app.get('/api/forgejo/status', async (req) => {
    requireOrgAdmin(req);
    const counts = get<{ repos: number; links: number }>(`SELECT (SELECT COUNT(*) FROM dev_repos) AS repos, (SELECT COUNT(*) FROM dev_links WHERE dismissed = 0) AS links`)!;
    return { configured: forgejoConfigured(), webhook_secret_configured: !!forgejoWebhookSecret(), ...counts, sync: syncStatus() };
  });

  app.post('/api/forgejo/sync', async (req) => {
    requireOrgAdmin(req);
    if (!forgejoConfigured()) throw new HttpError(400, 'Forgejo is not configured');
    void syncForgejo().catch((e) => req.log.error(e));
    return { ok: true, sync: syncStatus() };
  });
}
