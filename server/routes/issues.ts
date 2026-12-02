import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { all, get, id, insert, now, run } from '../db.ts';
import { HttpError, hasProjectRole, isOrgAdmin, requireProjectRole, requireUser, visibleProjectIds, type User } from '../auth.ts';
import {
  PRIORITIES,
  addComment,
  createIssue,
  deleteIssue,
  hydrate,
  listIssues,
  requireIssue,
  requireProject,
  updateIssue,
  watch,
  type IssueRow,
} from '../services/issues.ts';
import { config } from '../config.ts';
import { bus } from '../events.ts';

const csv = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

export const issueInputSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string(),
  type_id: z.string().nullable(),
  state_id: z.string(),
  priority: z.enum(PRIORITIES),
  estimate: z.number().min(0).nullable(),
  parent_id: z.string().nullable(),
  cycle_id: z.string().nullable(),
  start_date: z.string().nullable(),
  due_date: z.string().nullable(),
  position: z.number(),
  assignee_ids: z.array(z.string()),
  label_ids: z.array(z.string()),
  module_ids: z.array(z.string()),
});

/** Resolve an issue and check the user can at least view its project. */
export function loadIssue(user: User, idOrKey: string, min: 'viewer' | 'member' | 'admin' = 'viewer') {
  const issue = requireIssue(idOrKey);
  const project = requireProject(issue.project_id);
  requireProjectRole(user, project, min);
  return { issue, project };
}

export default async function issueRoutes(app: FastifyInstance) {
  /**
   * Issue search across visible projects. Filters are comma-separated lists.
   * `assignee=me` is supported. Used by the board, list, backlog, My Issues, MCP and Slack.
   */
  app.get<{ Querystring: Record<string, string | undefined> }>('/api/issues', async (req) => {
    const me = requireUser(req);
    const q = req.query;
    let projectIds = visibleProjectIds(me);
    if (q.project) {
      const wanted = csv(q.project)!.map((k) => requireProject(k).id);
      projectIds = projectIds.filter((p) => wanted.includes(p));
    }
    const assignees = csv(q.assignee)?.map((a) => (a === 'me' ? me.id : a));
    const rows = listIssues({
      projectIds,
      stateIds: csv(q.state),
      stateCategories: csv(q.category),
      assigneeIds: assignees?.filter((a) => a !== 'none'),
      unassigned: assignees?.includes('none'),
      labelIds: csv(q.label),
      typeIds: csv(q.type),
      priorities: csv(q.priority),
      cycleId: q.cycle,
      moduleId: q.module,
      moduleIds: csv(q.epic),
      stateNames: csv(q.status),
      labelNames: csv(q.labelName),
      estimates: csv(q.points),
      closedFrom: q.closedFrom,
      closedTo: q.closedTo,
      closedNone: q.closed === 'none',
      updatedFrom: q.updatedFrom,
      updatedTo: q.updatedTo,
      reporterId: q.reporter === 'me' ? me.id : q.reporter,
      watcherId: q.watching === 'me' ? me.id : q.watching,
      parentId: q.parent,
      intake: q.intake,
      archived: q.archived === 'true',
      from: q.from,
      to: q.to,
      q: q.q,
      updatedSince: q.updatedSince,
      orderBy: q.orderBy as any,
      limit: q.limit ? Number(q.limit) : undefined,
      offset: q.offset ? Number(q.offset) : undefined,
    });
    return hydrate(rows);
  });

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/issues', async (req) => {
    const me = requireUser(req);
    const project = requireProject(req.params.pid);
    requireProjectRole(me, project, 'member');
    const body = issueInputSchema.partial().extend({ title: z.string().min(1).max(500) }).parse(req.body);
    const issue = createIssue(me, project.id, body);
    return hydrate([issue])[0];
  });

  app.get<{ Params: { key: string } }>('/api/issues/:key', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key);
    const [dto] = hydrate([issue]);
    const children = hydrate(all<IssueRow>('SELECT * FROM issues WHERE parent_id = ? ORDER BY position, number', [issue.id]));
    const links = all<{ id: string; kind: string; direction: string; other_id: string }>(
      `SELECT id, kind, 'out' AS direction, target_id AS other_id FROM issue_links WHERE source_id = ?
       UNION ALL SELECT id, kind, 'in' AS direction, source_id AS other_id FROM issue_links WHERE target_id = ?`,
      [issue.id, issue.id],
    );
    const linkedIssues = new Map(hydrate(all<IssueRow>(`SELECT * FROM issues WHERE id IN (${links.map(() => '?').join(',') || "''"})`, links.map((l) => l.other_id))).map((i) => [i.id, i]));
    const visible = new Set(visibleProjectIds(me));
    return {
      ...dto,
      children,
      links: links
        .map((l) => ({ ...l, issue: linkedIssues.get(l.other_id) }))
        .filter((l) => l.issue && visible.has(l.issue.project_id)),
      attachments: all('SELECT * FROM attachments WHERE issue_id = ? ORDER BY created_at', [issue.id]),
      watching: !!get('SELECT 1 FROM issue_watchers WHERE issue_id = ? AND user_id = ?', [issue.id, me.id]),
      can_edit: hasProjectRole(me, project, 'member'),
    };
  });

  app.patch<{ Params: { key: string } }>('/api/issues/:key', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const body = issueInputSchema.partial().parse(req.body);
    return hydrate([updateIssue(me, issue, body)])[0];
  });

  /** Bulk edit from list/backlog multi-select. */
  app.post('/api/issues/bulk', async (req) => {
    const me = requireUser(req);
    const body = z.object({ ids: z.array(z.string()).min(1).max(500), patch: issueInputSchema.pick({ state_id: true, priority: true, cycle_id: true, estimate: true, assignee_ids: true, label_ids: true, module_ids: true, type_id: true, parent_id: true }).partial() }).parse(req.body);
    const out = [];
    for (const iid of body.ids) {
      const { issue } = loadIssue(me, iid, 'member');
      out.push(updateIssue(me, issue, body.patch));
    }
    return hydrate(out);
  });

  app.delete<{ Params: { key: string } }>('/api/issues/:key', async (req) => {
    const me = requireUser(req);
    const { issue, project } = loadIssue(me, req.params.key, 'member');
    if (issue.reporter_id !== me.id && !hasProjectRole(me, project, 'admin')) throw new HttpError(403, 'Only the reporter or a project admin can delete an issue');
    deleteIssue(me, issue);
    return { ok: true };
  });

  /** Move an issue to another project (gets a new key). */
  app.post<{ Params: { key: string } }>('/api/issues/:key/move', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const { project: targetKey } = z.object({ project: z.string() }).parse(req.body);
    const target = requireProject(targetKey);
    requireProjectRole(me, target, 'member');
    if (target.id === issue.project_id) return hydrate([issue])[0];
    const labels = all<{ name: string }>('SELECT l.name FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE il.issue_id = ?', [issue.id]).map((l) => l.name);
    const stateCat = get<{ category: string }>('SELECT category FROM states WHERE id = ?', [issue.state_id])!.category;
    const typeName = get<{ name: string }>('SELECT name FROM issue_types WHERE id = ?', [issue.type_id])?.name;
    const created = createIssue(me, target.id, {
      title: issue.title,
      description: issue.description,
      priority: issue.priority,
      estimate: issue.estimate,
      state_id: get<{ id: string }>('SELECT id FROM states WHERE project_id = ? AND category = ? ORDER BY position LIMIT 1', [target.id, stateCat])?.id,
      type_id: get<{ id: string }>('SELECT id FROM issue_types WHERE project_id = ? AND name = ?', [target.id, typeName ?? ''])?.id,
      assignee_ids: all<{ user_id: string }>('SELECT user_id FROM issue_assignees WHERE issue_id = ?', [issue.id]).map((a) => a.user_id),
      label_ids: labels.map((n) => get<{ id: string }>('SELECT id FROM labels WHERE project_id = ? AND name = ?', [target.id, n])?.id).filter(Boolean) as string[],
      reporter_id: issue.reporter_id,
    });
    run('UPDATE comments SET issue_id = ? WHERE issue_id = ?', [created.id, issue.id]);
    run('UPDATE activities SET issue_id = ? WHERE issue_id = ?', [created.id, issue.id]);
    run('UPDATE attachments SET issue_id = ? WHERE issue_id = ?', [created.id, issue.id]);
    run('UPDATE issues SET parent_id = NULL WHERE parent_id = ?', [issue.id]);
    const oldKey = `${requireProject(issue.project_id).key}-${issue.number}`;
    addComment(me, created, `Moved from ${oldKey}`, 'system');
    deleteIssue(me, issue);
    return hydrate([created])[0];
  });

  // ---- Comments & activity ----
  app.get<{ Params: { key: string } }>('/api/issues/:key/timeline', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key);
    const comments = all('SELECT *, \'comment\' AS item FROM comments WHERE issue_id = ?', [issue.id]);
    const activities = all('SELECT *, \'activity\' AS item FROM activities WHERE issue_id = ?', [issue.id]);
    const runs = all('SELECT id, status, mode, branch, pr_url, summary, error, cost_usd, triggered_by, created_at, finished_at, \'run\' AS item FROM claude_runs WHERE issue_id = ?', [issue.id]);
    return [...comments, ...activities, ...runs].sort((a: any, b: any) => (a.created_at < b.created_at ? -1 : 1));
  });

  app.post<{ Params: { key: string } }>('/api/issues/:key/comments', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'viewer');
    const { body } = z.object({ body: z.string().min(1).max(50000) }).parse(req.body);
    return addComment(me, issue, body);
  });

  app.patch<{ Params: { id: string } }>('/api/comments/:id', async (req) => {
    const me = requireUser(req);
    const c = get<{ id: string; author_id: string; issue_id: string }>('SELECT * FROM comments WHERE id = ?', [req.params.id]);
    if (!c) throw new HttpError(404, 'Comment not found');
    if (c.author_id !== me.id) throw new HttpError(403, 'You can only edit your own comments');
    const { body } = z.object({ body: z.string().min(1) }).parse(req.body);
    run('UPDATE comments SET body = ?, updated_at = ? WHERE id = ?', [body, now(), c.id]);
    const issue = requireIssue(c.issue_id);
    bus.publish({ type: 'comment.created', projectId: issue.project_id, issueId: issue.id, commentId: c.id, actorId: me.id });
    return get('SELECT * FROM comments WHERE id = ?', [c.id]);
  });

  app.delete<{ Params: { id: string } }>('/api/comments/:id', async (req) => {
    const me = requireUser(req);
    const c = get<{ id: string; author_id: string; issue_id: string }>('SELECT * FROM comments WHERE id = ?', [req.params.id]);
    if (!c) throw new HttpError(404, 'Comment not found');
    if (c.author_id !== me.id && !isOrgAdmin(me)) throw new HttpError(403, 'Forbidden');
    run('DELETE FROM comments WHERE id = ?', [c.id]);
    return { ok: true };
  });

  // ---- Watch ----
  app.put<{ Params: { key: string } }>('/api/issues/:key/watch', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key);
    watch(issue.id, me.id);
    return { ok: true };
  });
  app.delete<{ Params: { key: string } }>('/api/issues/:key/watch', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key);
    run('DELETE FROM issue_watchers WHERE issue_id = ? AND user_id = ?', [issue.id, me.id]);
    return { ok: true };
  });

  // ---- Links ----
  app.post<{ Params: { key: string } }>('/api/issues/:key/links', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const body = z.object({ target: z.string(), kind: z.enum(['blocks', 'blocked_by', 'relates', 'duplicates']) }).parse(req.body);
    const { issue: target } = loadIssue(me, body.target);
    if (target.id === issue.id) throw new HttpError(400, 'Cannot link an issue to itself');
    const [src, dst, kind] = body.kind === 'blocked_by' ? [target.id, issue.id, 'blocks'] : [issue.id, target.id, body.kind];
    run('INSERT OR IGNORE INTO issue_links (id, source_id, target_id, kind, created_at) VALUES (?, ?, ?, ?, ?)', [id(), src, dst, kind, now()]);
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [] });
    return { ok: true };
  });
  app.delete<{ Params: { key: string; linkId: string } }>('/api/issues/:key/links/:linkId', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    run('DELETE FROM issue_links WHERE id = ? AND (source_id = ? OR target_id = ?)', [req.params.linkId, issue.id, issue.id]);
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [] });
    return { ok: true };
  });

  // ---- Attachments ----
  app.post<{ Params: { key: string } }>('/api/issues/:key/attachments', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const file = await req.file();
    if (!file) throw new HttpError(400, 'No file');
    const aid = id();
    const dest = path.join(config.uploadsDir, aid);
    await pipeline(file.file, fs.createWriteStream(dest));
    if (file.file.truncated) {
      fs.rmSync(dest, { force: true });
      throw new HttpError(413, 'File too large (max 25 MB)');
    }
    const row = insert('attachments', { id: aid, issue_id: issue.id, uploader_id: me.id, filename: file.filename, mime: file.mimetype, size: fs.statSync(dest).size, created_at: now() });
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [] });
    return row;
  });

  app.get<{ Params: { id: string } }>('/api/attachments/:id', async (req, reply) => {
    const me = requireUser(req);
    const a = get<{ id: string; issue_id: string; filename: string; mime: string }>('SELECT * FROM attachments WHERE id = ?', [req.params.id]);
    if (!a) throw new HttpError(404, 'Not found');
    loadIssue(me, a.issue_id);
    const inline = /^image\/(png|jpe?g|gif|webp)$/.test(a.mime);
    reply.header('content-type', inline ? a.mime : 'application/octet-stream');
    reply.header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(a.filename)}"`);
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(fs.createReadStream(path.join(config.uploadsDir, a.id)));
  });

  app.delete<{ Params: { id: string } }>('/api/attachments/:id', async (req) => {
    const me = requireUser(req);
    const a = get<{ id: string; issue_id: string }>('SELECT * FROM attachments WHERE id = ?', [req.params.id]);
    if (!a) throw new HttpError(404, 'Not found');
    loadIssue(me, a.issue_id, 'member');
    run('DELETE FROM attachments WHERE id = ?', [a.id]);
    fs.rmSync(path.join(config.uploadsDir, a.id), { force: true });
    return { ok: true };
  });

  // ---- Notifications ----
  app.get<{ Querystring: { unread?: string } }>('/api/notifications', async (req) => {
    const me = requireUser(req);
    return all(
      `SELECT n.*, p.key || '-' || i.number AS issue_key, i.title AS issue_title FROM notifications n
         LEFT JOIN issues i ON i.id = n.issue_id LEFT JOIN projects p ON p.id = i.project_id
        WHERE n.user_id = ? ${req.query.unread ? 'AND n.read_at IS NULL' : ''} ORDER BY n.created_at DESC LIMIT 200`,
      [me.id],
    );
  });
  app.get('/api/notifications/count', async (req) => {
    const me = requireUser(req);
    return { unread: get<{ n: number }>('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL', [me.id])!.n };
  });
  app.post('/api/notifications/read', async (req) => {
    const me = requireUser(req);
    const { ids } = z.object({ ids: z.array(z.string()).optional() }).parse(req.body ?? {});
    if (ids?.length) run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [now(), me.id, ...ids]);
    else run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [now(), me.id]);
    return { ok: true };
  });
}
