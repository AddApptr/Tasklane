import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, getSetting, id, insert, now, run, setSetting, update } from '../db.ts';
import { HttpError, isOrgAdmin, randomToken, requireOrgAdmin, requireProjectRole, requireUser, visibleProjectIds } from '../auth.ts';
import { addComment, createIssue, hydrate, listIssues, requireProject, updateIssue, type IssueRow } from '../services/issues.ts';
import { bus, type AppEvent } from '../events.ts';
import { loadIssue } from './issues.ts';
import { bitbucketAuth, githubToken } from '../services/git.ts';
import { forgejoToken, forgejoUrl, forgejoWebhookSecret } from '../services/forgejo.ts';
import { config } from '../config.ts';

const LOGO_MIME = /^image\/(png|jpe?g|gif|webp)$/;
const LOGO_MAX = 2 * 1024 * 1024;
const logoPath = (lid: string) => path.join(config.uploadsDir, `workspace-logo-${lid}`);
/** Versioned URL of the uploaded workspace logo, or null when none is set. */
const workspaceLogoUrl = () => {
  const lid = getSetting('workspace_logo');
  return lid ? `/api/workspace/logo?v=${lid}` : null;
};

/** Epics, pages, intake, archive, worklogs, reactions, analytics, webhooks, search, SSE. */
export default async function extraRoutes(app: FastifyInstance) {
  // ---- Epics ----
  // An epic is an issue of an epic type (that is how Jira epics are imported); its issues are its direct children.
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/epics', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'viewer');
    return all(
      `SELECT e.id, e.project_id, e.number, ? || '-' || e.number AS key, e.title, e.color, e.start_date, e.due_date, e.updated_at,
         s.name AS state_name, s.color AS state_color, s.category AS state_category,
         (SELECT user_id FROM issue_assignees WHERE issue_id = e.id LIMIT 1) AS lead_id,
         (SELECT COUNT(*) FROM issues c WHERE c.parent_id = e.id AND c.archived_at IS NULL) AS total,
         (SELECT COUNT(*) FROM issues c JOIN states cs ON cs.id = c.state_id
           WHERE c.parent_id = e.id AND c.archived_at IS NULL AND cs.category IN ('completed','cancelled')) AS done
       FROM issues e JOIN issue_types t ON t.id = e.type_id JOIN states s ON s.id = e.state_id
       WHERE e.project_id = ? AND t.is_epic = 1 AND e.archived_at IS NULL AND (e.intake_status IS NULL OR e.intake_status = 'accepted')
       ORDER BY e.number DESC`,
      [p.key, p.id],
    );
  });

  // ---- Pages (docs) ----
  const canSeePage = (meId: string, page: { is_private: number; owner_id: string | null }) => !page.is_private || page.owner_id === meId;

  app.get<{ Params: { pid: string } }>('/api/projects/:pid/pages', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'viewer');
    return all<any>('SELECT id, parent_id, title, owner_id, is_private, archived, created_at, updated_at, updated_by FROM pages WHERE project_id = ? ORDER BY title', [p.id]).filter((pg) => canSeePage(me.id, pg));
  });
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/pages', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'member');
    const body = z.object({ title: z.string().default('Untitled'), body: z.string().default(''), parent_id: z.string().nullable().default(null), is_private: z.boolean().default(false) }).parse(req.body);
    return insert('pages', { id: id(), project_id: p.id, ...body, owner_id: me.id, created_at: now(), updated_at: now(), updated_by: me.id });
  });
  app.get<{ Params: { id: string } }>('/api/pages/:id', async (req) => {
    const me = requireUser(req);
    const pg = get<any>('SELECT * FROM pages WHERE id = ?', [req.params.id]);
    if (!pg) throw new HttpError(404, 'Page not found');
    requireProjectRole(me, requireProject(pg.project_id), 'viewer');
    if (!canSeePage(me.id, pg)) throw new HttpError(404, 'Page not found');
    return pg;
  });
  app.patch<{ Params: { id: string } }>('/api/pages/:id', async (req) => {
    const me = requireUser(req);
    const pg = get<any>('SELECT * FROM pages WHERE id = ?', [req.params.id]);
    if (!pg || !canSeePage(me.id, pg)) throw new HttpError(404, 'Page not found');
    requireProjectRole(me, requireProject(pg.project_id), 'member');
    const body = z.object({ title: z.string(), body: z.string(), parent_id: z.string().nullable(), is_private: z.boolean(), archived: z.boolean() }).partial().parse(req.body);
    if (body.is_private !== undefined && pg.owner_id !== me.id) throw new HttpError(403, 'Only the owner can change page visibility');
    update('pages', pg.id, { ...body, updated_at: now(), updated_by: me.id });
    return get('SELECT * FROM pages WHERE id = ?', [pg.id]);
  });
  app.delete<{ Params: { id: string } }>('/api/pages/:id', async (req) => {
    const me = requireUser(req);
    const pg = get<any>('SELECT * FROM pages WHERE id = ?', [req.params.id]);
    if (!pg || !canSeePage(me.id, pg)) throw new HttpError(404, 'Page not found');
    const role = requireProjectRole(me, requireProject(pg.project_id), 'member');
    if (pg.owner_id !== me.id && role !== 'admin') throw new HttpError(403, 'Only the owner or a project admin can delete a page');
    run('DELETE FROM pages WHERE id = ?', [pg.id]);
    return { ok: true };
  });

  // ---- Intake (triage) ----
  /** Anyone who can view the project (including viewers and guests with access) can file into intake. */
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/intake', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'viewer');
    if (!p.intake_enabled) throw new HttpError(400, 'Intake is disabled for this project');
    const body = z.object({ title: z.string().min(1), description: z.string().default(''), priority: z.enum(['urgent', 'high', 'medium', 'low', 'none']).default('none') }).parse(req.body);
    return hydrate([createIssue(me, p.id, { ...body, intake_status: 'pending', intake_source: 'web' })])[0];
  });
  app.post<{ Params: { key: string } }>('/api/issues/:key/intake', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const body = z.object({ action: z.enum(['accept', 'decline', 'snooze', 'duplicate']), until: z.string().optional(), duplicateOf: z.string().optional(), state_id: z.string().optional(), reason: z.string().optional() }).parse(req.body);
    const status = { accept: 'accepted', decline: 'declined', snooze: 'snoozed', duplicate: 'duplicate' }[body.action] as IssueRow['intake_status'];
    if (body.action === 'snooze') run('UPDATE issues SET snoozed_until = ? WHERE id = ?', [body.until ?? new Date(Date.now() + 7 * 86400_000).toISOString(), issue.id]);
    if (body.action === 'duplicate' && body.duplicateOf) {
      const { issue: target } = loadIssue(me, body.duplicateOf);
      run('INSERT OR IGNORE INTO issue_links (id, source_id, target_id, kind, created_at) VALUES (?, ?, ?, ?, ?)', [id(), issue.id, target.id, 'duplicates', now()]);
    }
    const updated = updateIssue(me, issue, { intake_status: status, state_id: body.state_id });
    if (body.reason) addComment(me, updated, `**Intake ${status}:** ${body.reason}`, 'system');
    return hydrate([updated])[0];
  });

  // ---- Archive ----
  app.post<{ Params: { key: string } }>('/api/issues/:key/archive', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const cat = get<{ category: string }>('SELECT category FROM states WHERE id = ?', [issue.state_id])!.category;
    if (!['completed', 'cancelled'].includes(cat)) throw new HttpError(400, 'Only completed or cancelled issues can be archived');
    run('UPDATE issues SET archived_at = ? WHERE id = ?', [now(), issue.id]);
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [{ field: 'archived', old: null, new: 'true' }] });
    return { ok: true };
  });
  app.delete<{ Params: { key: string } }>('/api/issues/:key/archive', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    run('UPDATE issues SET archived_at = NULL WHERE id = ?', [issue.id]);
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [{ field: 'archived', old: 'true', new: null }] });
    return { ok: true };
  });

  // Archive sweep: everything closed that is no longer in play. An issue stays if it is open (the backlog and
  // work in progress are never archived) or if it sits in a sprint that is still active or planned, so the
  // current sprint keeps its Done column. `dry_run` only counts.
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/archive-closed', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'admin');
    const body = z.object({ dry_run: z.boolean().optional() }).parse(req.body ?? {});
    const where = `project_id = ? AND archived_at IS NULL
      AND state_id IN (SELECT id FROM states WHERE category IN ('completed','cancelled'))
      AND (cycle_id IS NULL OR cycle_id IN (SELECT id FROM cycles WHERE status = 'completed'))`;
    const count = get<{ n: number }>(`SELECT COUNT(*) n FROM issues WHERE ${where}`, [p.id])!.n;
    if (!body.dry_run && count) {
      run(`UPDATE issues SET archived_at = ? WHERE ${where}`, [now(), p.id]);
      bus.publish({ type: 'project.updated', projectId: p.id });
    }
    return { archived: body.dry_run ? 0 : count, matching: count };
  });

  // ---- Worklogs (time tracking) ----
  app.get<{ Params: { key: string } }>('/api/issues/:key/worklogs', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key);
    return all('SELECT * FROM worklogs WHERE issue_id = ? ORDER BY logged_on DESC, created_at DESC', [issue.id]);
  });
  app.post<{ Params: { key: string } }>('/api/issues/:key/worklogs', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const body = z.object({ minutes: z.number().int().positive().max(24 * 60), note: z.string().default(''), logged_on: z.string().default(() => new Date().toISOString().slice(0, 10)) }).parse(req.body);
    const row = insert('worklogs', { id: id(), issue_id: issue.id, user_id: me.id, ...body, created_at: now() });
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [] });
    return row;
  });
  app.delete<{ Params: { id: string } }>('/api/worklogs/:id', async (req) => {
    const me = requireUser(req);
    const w = get<{ user_id: string; issue_id: string }>('SELECT * FROM worklogs WHERE id = ?', [req.params.id]);
    if (!w) throw new HttpError(404, 'Not found');
    if (w.user_id !== me.id && !isOrgAdmin(me)) throw new HttpError(403, 'Forbidden');
    run('DELETE FROM worklogs WHERE id = ?', [req.params.id]);
    return { ok: true };
  });

  // ---- Comment reactions ----
  app.post<{ Params: { id: string } }>('/api/comments/:id/reactions', async (req) => {
    const me = requireUser(req);
    const c = get<{ issue_id: string }>('SELECT issue_id FROM comments WHERE id = ?', [req.params.id]);
    if (!c) throw new HttpError(404, 'Comment not found');
    const { issue } = loadIssue(me, c.issue_id);
    const { emoji } = z.object({ emoji: z.string().min(1).max(16) }).parse(req.body);
    const exists = get('SELECT 1 FROM comment_reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?', [req.params.id, me.id, emoji]);
    if (exists) run('DELETE FROM comment_reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?', [req.params.id, me.id, emoji]);
    else run('INSERT INTO comment_reactions (comment_id, user_id, emoji) VALUES (?, ?, ?)', [req.params.id, me.id, emoji]);
    bus.publish({ type: 'comment.created', projectId: issue.project_id, issueId: issue.id, commentId: req.params.id, actorId: me.id });
    return { ok: true };
  });
  app.get<{ Params: { key: string } }>('/api/issues/:key/reactions', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key);
    return all('SELECT r.* FROM comment_reactions r JOIN comments c ON c.id = r.comment_id WHERE c.issue_id = ?', [issue.id]);
  });

  // ---- Analytics ----
  app.get<{ Querystring: { project?: string; cycle?: string; epic?: string; from?: string; to?: string } }>('/api/analytics', async (req) => {
    const me = requireUser(req);
    let projectIds = visibleProjectIds(me);
    if (req.query.project) {
      const p = requireProject(req.query.project);
      projectIds = projectIds.filter((x) => x === p.id);
    }
    if (!projectIds.length) return { byState: [], byAssignee: [], byPriority: [], byLabel: [], byType: [], trend: [], bucket: 'week', totals: {} };
    const isDay = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
    const from = isDay(req.query.from) ? req.query.from! : undefined;
    const to = isDay(req.query.to) ? req.query.to! : undefined;
    const ph = projectIds.map(() => '?').join(',');
    const scope: string[] = [`i.project_id IN (${ph})`, 'i.archived_at IS NULL', `(i.intake_status IS NULL OR i.intake_status = 'accepted')`];
    const params: any[] = [...projectIds];
    if (req.query.cycle) {
      scope.push('i.cycle_id = ?');
      params.push(req.query.cycle);
    }
    if (req.query.epic) {
      scope.push('i.parent_id = ?');
      params.push(req.query.epic);
    }
    // Trend uses the base scope (so issues created before the range but closed inside it still count as closed);
    // every other breakdown is limited to issues created within the range.
    const baseW = scope.join(' AND ');
    const baseParams = [...params];
    if (from) {
      scope.push('date(i.created_at) >= ?');
      params.push(from);
    }
    if (to) {
      scope.push('date(i.created_at) <= ?');
      params.push(to);
    }
    const W = scope.join(' AND ');
    const byState = all(`SELECT s.category, s.name, s.color, COUNT(*) n, COALESCE(SUM(i.estimate),0) pts FROM issues i JOIN states s ON s.id = i.state_id WHERE ${W} GROUP BY s.category, s.name, s.color ORDER BY MIN(s.position)`, params);
    const byAssignee = all(
      `SELECT COALESCE(u.id,'none') id, COALESCE(u.name,'Unassigned') name, u.color, u.avatar_url,
              COUNT(*) n, SUM(CASE WHEN s.category = 'completed' THEN 1 ELSE 0 END) done, COALESCE(SUM(i.estimate),0) pts
         FROM issues i JOIN states s ON s.id = i.state_id
         LEFT JOIN issue_assignees a ON a.issue_id = i.id LEFT JOIN users u ON u.id = a.user_id
        WHERE ${W} GROUP BY u.id ORDER BY n DESC`,
      params,
    );
    const byPriority = all(`SELECT i.priority, COUNT(*) n FROM issues i JOIN states s ON s.id = i.state_id WHERE ${W} AND s.category NOT IN ('completed','cancelled') GROUP BY i.priority`, params);
    const byLabel = all(`SELECT l.name, l.color, COUNT(*) n FROM issues i JOIN issue_labels il ON il.issue_id = i.id JOIN labels l ON l.id = il.label_id WHERE ${W} GROUP BY l.name, l.color ORDER BY n DESC LIMIT 20`, params);
    const byType = all(`SELECT t.name, t.color, COUNT(*) n FROM issues i JOIN issue_types t ON t.id = i.type_id WHERE ${W} GROUP BY t.name, t.color ORDER BY n DESC`, params);
    const trendTo = to ?? new Date().toISOString().slice(0, 10);
    const trendFrom = from ?? addDaysUTC(trendTo, -77);
    // Weekly buckets (keyed by their Monday) for ranges up to ~6 months, monthly beyond that.
    const bucket: 'week' | 'month' = (Date.parse(trendTo) - Date.parse(trendFrom)) / 86400_000 > 183 ? 'month' : 'week';
    const keyExpr = (col: string) => (bucket === 'week' ? `date(${col}, 'weekday 0', '-6 days')` : `strftime('%Y-%m', ${col})`);
    const inRange = (col: string) => `${col} IS NOT NULL AND date(${col}) >= ? AND date(${col}) <= ?`;
    const created = all<{ week: string; n: number }>(`SELECT ${keyExpr('i.created_at')} week, COUNT(*) n FROM issues i WHERE ${baseW} AND ${inRange('i.created_at')} GROUP BY week`, [...baseParams, trendFrom, trendTo]);
    const closed = all<{ week: string; n: number }>(`SELECT ${keyExpr('i.completed_at')} week, COUNT(*) n FROM issues i WHERE ${baseW} AND ${inRange('i.completed_at')} GROUP BY week`, [...baseParams, trendFrom, trendTo]);
    const keys: string[] = [];
    if (bucket === 'week') {
      const d = new Date(trendFrom + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
      for (; d.toISOString().slice(0, 10) <= trendTo && keys.length < 60; d.setUTCDate(d.getUTCDate() + 7)) keys.push(d.toISOString().slice(0, 10));
    } else {
      const d = new Date(trendFrom.slice(0, 7) + '-01T00:00:00Z');
      for (; d.toISOString().slice(0, 7) <= trendTo.slice(0, 7) && keys.length < 120; d.setUTCMonth(d.getUTCMonth() + 1)) keys.push(d.toISOString().slice(0, 7));
    }
    const trend = keys.map((week) => ({ week, created: created.find((c) => c.week === week)?.n ?? 0, closed: closed.find((c) => c.week === week)?.n ?? 0 }));
    const totals = get(
      `SELECT COUNT(*) total, SUM(CASE WHEN s.category IN ('completed','cancelled') THEN 0 ELSE 1 END) open,
              SUM(CASE WHEN i.due_date < date('now') AND s.category NOT IN ('completed','cancelled') THEN 1 ELSE 0 END) overdue,
              COALESCE(SUM(CASE WHEN s.category = 'completed' THEN i.estimate END),0) done_pts, COALESCE(SUM(i.estimate),0) pts
         FROM issues i JOIN states s ON s.id = i.state_id WHERE ${W}`,
      params,
    );
    // Logged time counts by the day the work was logged, not when the issue was created.
    const wl: string[] = [];
    const wlParams: any[] = [...baseParams];
    if (from) wl.push('w.logged_on >= ?'), wlParams.push(from);
    if (to) wl.push('w.logged_on <= ?'), wlParams.push(to);
    const minutes = get<{ m: number }>(`SELECT COALESCE(SUM(w.minutes),0) m FROM worklogs w JOIN issues i ON i.id = w.issue_id WHERE ${[baseW, ...wl].join(' AND ')}`, wlParams)!.m;
    return { byState, byAssignee, byPriority, byLabel, byType, trend, bucket, from: trendFrom, to: trendTo, totals: { ...totals, logged_minutes: minutes } };
  });

  // ---- Reports: work closed in a time window ----
  // from/to are ISO timestamps (from inclusive, to exclusive) so the client decides what "a day" means in its timezone.
  // Archived issues are included: auto-archive would otherwise make older periods shrink over time.
  app.get<{ Querystring: { from?: string; to?: string; project?: string; cancelled?: string } }>('/api/reports/completed', async (req) => {
    const me = requireUser(req);
    const isTs = (v?: string) => !!v && !Number.isNaN(Date.parse(v));
    if (!isTs(req.query.from) || !isTs(req.query.to)) throw new HttpError(400, 'from and to must be ISO timestamps');
    const from = new Date(req.query.from!).toISOString();
    const to = new Date(req.query.to!).toISOString();
    let projectIds = visibleProjectIds(me);
    if (req.query.project) {
      const p = requireProject(req.query.project);
      projectIds = projectIds.filter((x) => x === p.id);
    }
    if (!projectIds.length) return { from, to, issues: [], labels: [] };
    const categories = req.query.cancelled === 'false' ? ['completed'] : ['completed', 'cancelled'];
    const rows = all<IssueRow>(
      `SELECT i.* FROM issues i JOIN states s ON s.id = i.state_id
        WHERE i.project_id IN (${projectIds.map(() => '?').join(',')})
          AND s.category IN (${categories.map(() => '?').join(',')})
          AND (i.intake_status IS NULL OR i.intake_status = 'accepted')
          AND i.completed_at >= ? AND i.completed_at < ?
        ORDER BY i.completed_at DESC`,
      [...projectIds, ...categories, from, to],
    );
    const issues = hydrate(rows);
    const labelIds = [...new Set(issues.flatMap((i) => i.label_ids))];
    const labels = labelIds.length ? all(`SELECT id, name, color FROM labels WHERE id IN (${labelIds.map(() => '?').join(',')})`, labelIds) : [];
    return { from, to, issues, labels };
  });

  // ---- Home dashboard ----
  app.get('/api/home', async (req) => {
    const me = requireUser(req);
    const projectIds = visibleProjectIds(me);
    const assigned = hydrate(listIssues({ projectIds, assigneeIds: [me.id], stateCategories: ['unstarted', 'started', 'backlog'], orderBy: 'priority', limit: 50 }));
    const overdue = assigned.filter((i) => i.due_date && i.due_date < new Date().toISOString().slice(0, 10));
    const created = hydrate(all<IssueRow>('SELECT * FROM issues WHERE reporter_id = ? AND archived_at IS NULL ORDER BY created_at DESC LIMIT 10', [me.id]));
    const recent = projectIds.length
      ? all(
          `SELECT a.*, p.key || '-' || i.number AS issue_key, i.title AS issue_title, u.name AS actor_name, u.color AS actor_color, u.avatar_url AS actor_avatar FROM activities a
             JOIN issues i ON i.id = a.issue_id JOIN projects p ON p.id = i.project_id LEFT JOIN users u ON u.id = a.actor_id
            WHERE i.project_id IN (${projectIds.map(() => '?').join(',')}) AND i.archived_at IS NULL ORDER BY a.created_at DESC LIMIT 30`,
          projectIds,
        )
      : [];
    const activeCycles = projectIds.length
      ? all(
          `SELECT c.*, p.key AS project_key,
             (SELECT COUNT(*) FROM issues i WHERE i.cycle_id = c.id AND i.archived_at IS NULL) total,
             (SELECT COUNT(*) FROM issues i JOIN states s ON s.id = i.state_id WHERE i.cycle_id = c.id AND i.archived_at IS NULL AND s.category IN ('completed','cancelled')) done
             FROM cycles c JOIN projects p ON p.id = c.project_id WHERE c.status = 'active' AND c.project_id IN (${projectIds.map(() => '?').join(',')})`,
          projectIds,
        )
      : [];
    return { assigned, overdue, created, recent, activeCycles, workspaceName: getSetting('workspace_name') ?? 'Tasklane' };
  });

  // ---- Global search (command palette) ----
  app.get<{ Querystring: { q?: string } }>('/api/search', async (req) => {
    const me = requireUser(req);
    const q = (req.query.q ?? '').trim();
    if (!q) return { issues: [], projects: [], pages: [] };
    const projectIds = visibleProjectIds(me);
    const issues = hydrate(listIssues({ projectIds, q, intake: 'all', orderBy: 'updated', limit: 20 }));
    const projects = all<any>('SELECT id, key, name, color FROM projects WHERE (name LIKE ? OR key LIKE ?) LIMIT 10', [`%${q}%`, `%${q}%`]).filter((p) => projectIds.includes(p.id));
    const pages = projectIds.length
      ? all<any>(
          `SELECT pg.id, pg.title, pg.project_id, pg.is_private, pg.owner_id, p.key AS project_key FROM pages pg JOIN projects p ON p.id = pg.project_id
            WHERE pg.project_id IN (${projectIds.map(() => '?').join(',')}) AND (pg.title LIKE ? OR pg.body LIKE ?) LIMIT 10`,
          [...projectIds, `%${q}%`, `%${q}%`],
        ).filter((pg) => !pg.is_private || pg.owner_id === me.id)
      : [];
    return { issues, projects, pages };
  });

  // ---- Workspace settings ----
  app.get('/api/workspace', async (req) => {
    requireUser(req);
    return {
      name: getSetting('workspace_name') ?? 'Tasklane',
      logoUrl: workspaceLogoUrl(),
      slack: { botTokenConfigured: !!(process.env.SLACK_BOT_TOKEN || getSetting('slack_bot_token')), signingSecretConfigured: !!(process.env.SLACK_SIGNING_SECRET || getSetting('slack_signing_secret')), defaultChannel: getSetting('slack_default_channel') },
      claude: { apiKeyConfigured: !!(process.env.ANTHROPIC_API_KEY || getSetting('anthropic_api_key')), model: getSetting('claude_model') ?? process.env.TASKLANE_CLAUDE_MODEL ?? 'claude-opus-5-5' },
      git: { githubTokenConfigured: !!githubToken(), bitbucketConfigured: !!bitbucketAuth(), bitbucketEmail: bitbucketAuth()?.email ?? getSetting('bitbucket_email') },
      forgejo: {
        url: forgejoUrl(),
        urlFromEnv: !!process.env.FORGEJO_URL,
        tokenConfigured: !!forgejoToken(),
        tokenFromEnv: !!process.env.FORGEJO_TOKEN,
        webhookSecretConfigured: !!forgejoWebhookSecret(),
        webhookSecretFromEnv: !!process.env.FORGEJO_WEBHOOK_SECRET,
        lastSync: getSetting('forgejo_last_sync'),
      },
    };
  });
  app.patch('/api/workspace', async (req) => {
    requireOrgAdmin(req);
    const body = z
      .object({
        name: z.string().min(1),
        slack_bot_token: z.string().nullable(),
        slack_signing_secret: z.string().nullable(),
        slack_default_channel: z.string().nullable(),
        anthropic_api_key: z.string().nullable(),
        claude_model: z.string().nullable(),
        github_token: z.string().nullable(),
        bitbucket_email: z.string().nullable(),
        bitbucket_api_token: z.string().nullable(),
        forgejo_url: z.string().nullable(),
        forgejo_token: z.string().nullable(),
        forgejo_webhook_secret: z.string().nullable(),
      })
      .partial()
      .parse(req.body);
    for (const [k, v] of Object.entries(body)) setSetting(k === 'name' ? 'workspace_name' : k, v === '' ? null : (v ?? null));
    return { ok: true };
  });

  // ---- Workspace logo (sidebar mark + favicon) ----
  // Served without auth so the browser can use it as the favicon on the sign-in page too.
  app.get('/api/workspace/logo', async (_req, reply) => {
    const lid = getSetting('workspace_logo');
    const mime = getSetting('workspace_logo_mime');
    if (!lid || !mime || !fs.existsSync(logoPath(lid))) throw new HttpError(404, 'Not found');
    reply.header('content-type', mime);
    reply.header('cache-control', 'public, max-age=31536000, immutable');
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(fs.createReadStream(logoPath(lid)));
  });
  app.post('/api/workspace/logo', async (req) => {
    requireOrgAdmin(req);
    const file = await req.file({ limits: { fileSize: LOGO_MAX } });
    if (!file) throw new HttpError(400, 'No file');
    if (!LOGO_MIME.test(file.mimetype)) {
      file.file.resume();
      throw new HttpError(400, 'Use a PNG, JPEG, GIF or WebP image');
    }
    const lid = id();
    const dest = logoPath(lid);
    await pipeline(file.file, fs.createWriteStream(dest));
    if (file.file.truncated) {
      fs.rmSync(dest, { force: true });
      throw new HttpError(413, 'Image too large (max 2 MB)');
    }
    const old = getSetting('workspace_logo');
    setSetting('workspace_logo', lid);
    setSetting('workspace_logo_mime', file.mimetype);
    if (old) fs.rmSync(logoPath(old), { force: true });
    return { logoUrl: workspaceLogoUrl() };
  });
  app.delete('/api/workspace/logo', async (req) => {
    requireOrgAdmin(req);
    const old = getSetting('workspace_logo');
    setSetting('workspace_logo', null);
    setSetting('workspace_logo_mime', null);
    if (old) fs.rmSync(logoPath(old), { force: true });
    return { ok: true };
  });

  // ---- Outgoing webhooks ----
  app.get('/api/webhooks', async (req) => {
    requireOrgAdmin(req);
    return all<any>('SELECT id, url, events, project_id, active, last_status, last_error, created_at FROM webhooks ORDER BY created_at').map((w) => ({ ...w, events: JSON.parse(w.events) }));
  });
  app.post('/api/webhooks', async (req) => {
    requireOrgAdmin(req);
    const body = z.object({ url: z.url(), events: z.array(z.string()).default(['*']), project_id: z.string().nullable().default(null) }).parse(req.body);
    const secret = randomToken(24);
    insert('webhooks', { id: id(), url: body.url, events: body.events, project_id: body.project_id, secret, created_at: now() });
    return { ok: true, secret };
  });
  app.patch<{ Params: { id: string } }>('/api/webhooks/:id', async (req) => {
    requireOrgAdmin(req);
    update('webhooks', req.params.id, z.object({ url: z.url(), events: z.array(z.string()), active: z.boolean() }).partial().parse(req.body));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/webhooks/:id', async (req) => {
    requireOrgAdmin(req);
    run('DELETE FROM webhooks WHERE id = ?', [req.params.id]);
    return { ok: true };
  });

  // ---- Server-sent events: clients refetch on these signals ----
  app.get('/api/events', async (req, reply) => {
    const me = requireUser(req);
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    reply.raw.write('retry: 3000\n\n');
    let visible = new Set(visibleProjectIds(me));
    let lastRefresh = Date.now();
    const send = (e: AppEvent) => {
      if (e.type === 'notification') {
        if (e.userId === me.id) reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
        return;
      }
      if (Date.now() - lastRefresh > 10_000) {
        visible = new Set(visibleProjectIds(me));
        lastRefresh = Date.now();
      }
      if (visible.has(e.projectId)) reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
    };
    const unsub = bus.subscribe(send);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => {
      unsub();
      clearInterval(ping);
    });
  });
}


function addDaysUTC(day: string, n: number) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
}
