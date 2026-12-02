import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get } from '../db.ts';
import { HttpError, hasProjectRole, requireUser } from '../auth.ts';
import { createIssue, hydrate, requireProject, updateIssue } from '../services/issues.ts';
import { breakdownIssue, draftIssue, estimateIssue, refineIssue, summarizeIssue } from '../services/ai.ts';
import { cancelRun, enqueueRun } from '../services/runner.ts';
import { loadIssue } from './issues.ts';

export default async function claudeRoutes(app: FastifyInstance) {
  // ---- AI assist (Messages API) ----
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/ai/draft', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    if (!hasProjectRole(me, p, 'viewer')) throw new HttpError(404, 'Project not found');
    const { text } = z.object({ text: z.string().min(3).max(20000) }).parse(req.body);
    const d = await draftIssue(p, text);
    // Resolve names from the model to ids the client can submit directly.
    const type = d.type ? get<{ id: string }>('SELECT id FROM issue_types WHERE project_id = ? AND name = ? COLLATE NOCASE', [p.id, d.type]) : undefined;
    const labels = d.labels.map((n) => get<{ id: string }>('SELECT id FROM labels WHERE project_id = ? AND name = ? COLLATE NOCASE', [p.id, n])?.id).filter(Boolean);
    return { title: d.title, description: d.description, priority: d.priority, estimate: d.estimate, type_id: type?.id ?? null, label_ids: labels };
  });

  app.post<{ Params: { key: string } }>('/api/issues/:key/ai/refine', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key, 'member');
    return refineIssue(project, issue);
  });

  app.post<{ Params: { key: string } }>('/api/issues/:key/ai/estimate', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key, 'member');
    return estimateIssue(project, issue);
  });

  app.post<{ Params: { key: string } }>('/api/issues/:key/ai/summarize', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key, 'viewer');
    return summarizeIssue(project, issue);
  });

  /** Proposes sub-issues; with `create: true` (and the accepted list) it creates them. */
  app.post<{ Params: { key: string } }>('/api/issues/:key/ai/breakdown', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key, 'member');
    const body = z.object({ create: z.array(z.object({ title: z.string().min(1), description: z.string().default(''), estimate: z.number().nullable().default(null) })).optional() }).parse(req.body ?? {});
    if (!body.create) return breakdownIssue(project, issue);
    const subType = get<{ id: string }>('SELECT id FROM issue_types WHERE project_id = ? AND is_subtask = 1 ORDER BY position LIMIT 1', [project.id]);
    const created = body.create.map((s) =>
      createIssue(me, project.id, { title: s.title, description: s.description, estimate: s.estimate, parent_id: issue.id, type_id: subType?.id, cycle_id: issue.cycle_id, priority: issue.priority }),
    );
    return hydrate(created);
  });

  // ---- Claude execution (Agent SDK) ----
  app.post<{ Params: { key: string } }>('/api/issues/:key/claude/runs', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key, 'member');
    if (!hasProjectRole(me, project, project.claude_min_role as 'admin' | 'member')) throw new HttpError(403, `Running Claude requires project ${project.claude_min_role} role`);
    const body = z.object({ mode: z.enum(['implement', 'plan']).default('implement'), instructions: z.string().max(20000).default(''), assignToClaude: z.boolean().default(false) }).parse(req.body ?? {});
    const runId = enqueueRun(me, issue, { mode: body.mode, instructions: body.instructions });
    if (body.assignToClaude) {
      const bot = get<{ id: string }>(`SELECT id FROM users WHERE is_bot = 1 AND email = 'claude@tasklane.local'`);
      const cur = all<{ user_id: string }>('SELECT user_id FROM issue_assignees WHERE issue_id = ?', [issue.id]).map((a) => a.user_id);
      if (bot && !cur.includes(bot.id)) updateIssue(me, issue, { assignee_ids: [...cur, bot.id] });
    }
    return { runId };
  });

  app.get<{ Params: { key: string } }>('/api/issues/:key/claude/runs', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key);
    return all('SELECT * FROM claude_runs WHERE issue_id = ? ORDER BY created_at DESC', [issue.id]);
  });

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/claude/runs/:id', async (req) => {
    const me = requireUser(req);
    const r = get<{ issue_id: string }>('SELECT * FROM claude_runs WHERE id = ?', [req.params.id]);
    if (!r) throw new HttpError(404, 'Run not found');
    loadIssue(me, r.issue_id);
    return { ...r, events: all('SELECT * FROM claude_run_events WHERE run_id = ? AND id > ? ORDER BY id', [req.params.id, Number(req.query.after ?? 0)]) };
  });

  app.post<{ Params: { id: string } }>('/api/claude/runs/:id/cancel', async (req) => {
    const me = requireUser(req);
    const r = get<{ issue_id: string }>('SELECT * FROM claude_runs WHERE id = ?', [req.params.id]);
    if (!r) throw new HttpError(404, 'Run not found');
    loadIssue(me, r.issue_id, 'member');
    cancelRun(req.params.id);
    return { ok: true };
  });

  /** Instance-wide run history for the Claude dashboard. */
  app.get('/api/claude/runs', async (req) => {
    const me = requireUser(req);
    const rows = all<any>(
      `SELECT r.*, p.key || '-' || i.number AS issue_key, i.title AS issue_title, i.project_id FROM claude_runs r
         JOIN issues i ON i.id = r.issue_id JOIN projects p ON p.id = i.project_id ORDER BY r.created_at DESC LIMIT 200`,
    );
    return rows.filter((r) => hasProjectRole(me, requireProject(r.project_id), 'viewer'));
  });
}
