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
  moveIssues,
  mentionedUserIds,
  notifyMentions,
  placeIssue,
  reorderIssues,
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
  // Epics: their colour; null = derived from the id.
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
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
      epicIds: csv(q.epic),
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
      archived: q.archived === 'all' ? 'all' : q.archived === 'true',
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
    const children = hydrate(all<IssueRow>('SELECT * FROM issues WHERE parent_id = ? AND archived_at IS NULL ORDER BY position, number', [issue.id]));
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

  /**
   * Manual order. `{ keys }` puts those issues into exactly that order (they trade the slots they already hold, other
   * issues stay where they are); `{ key, before | after }` moves one issue next to another.
   */
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/issues/reorder', async (req) => {
    const me = requireUser(req);
    const project = requireProject(req.params.pid);
    requireProjectRole(me, project, 'member');
    const body = z
      .union([
        z.object({ keys: z.array(z.string()).min(1).max(5000) }),
        z.object({ key: z.string(), before: z.string().optional(), after: z.string().optional() }).refine((b) => !!b.before !== !!b.after, 'Pass exactly one of before / after'),
      ])
      .parse(req.body);
    const inProject = (k: string) => {
      const issue = requireIssue(k);
      if (issue.project_id !== project.id) throw new HttpError(400, `${k} is not in project ${project.key}`);
      return issue;
    };
    if ('keys' in body) return { moved: reorderIssues(me, project.id, body.keys.map((k) => inProject(k).id)) };
    return { moved: placeIssue(me, inProject(body.key), inProject((body.before ?? body.after)!), body.before ? 'before' : 'after') };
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
    return hydrate(moveIssues(me, [issue], target))[0];
  });

  /**
   * Move several issues to another project at once, all or none: every issue is checked first, and the moves share
   * one transaction. Issues already there are left alone; parent/child links among the moved issues survive.
   */
  app.post('/api/issues/bulk-move', async (req) => {
    const me = requireUser(req);
    const body = z.object({ ids: z.array(z.string()).min(1).max(500), project: z.string() }).parse(req.body);
    const target = requireProject(body.project);
    requireProjectRole(me, target, 'member');
    const issues = [...new Set(body.ids)].map((iid) => loadIssue(me, iid, 'member').issue);
    return hydrate(moveIssues(me, issues, target));
  });

  // ---- Comments & activity ----
  app.get<{ Params: { key: string } }>('/api/issues/:key/timeline', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key);
    const comments = all('SELECT *, \'comment\' AS item FROM comments WHERE issue_id = ?', [issue.id]);
    // State changes carry the state names, looked up in any project: an issue moved from another project keeps
    // activities that point at that project's states.
    const activities = all(
      `SELECT a.*, 'activity' AS item,
              CASE WHEN a.field = 'state_id' THEN (SELECT name FROM states WHERE id = a.old_value) END AS old_state_name,
              CASE WHEN a.field = 'state_id' THEN (SELECT name FROM states WHERE id = a.new_value) END AS new_state_name
         FROM activities a WHERE a.issue_id = ?`,
      [issue.id],
    );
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
    const c = get<{ id: string; author_id: string; issue_id: string; body: string }>('SELECT * FROM comments WHERE id = ?', [req.params.id]);
    if (!c) throw new HttpError(404, 'Comment not found');
    if (c.author_id !== me.id) throw new HttpError(403, 'You can only edit your own comments');
    const { body } = z.object({ body: z.string().min(1) }).parse(req.body);
    run('UPDATE comments SET body = ?, updated_at = ? WHERE id = ?', [body, now(), c.id]);
    const issue = requireIssue(c.issue_id);
    // A mention added while editing counts like one in a new comment; people already mentioned are not told twice.
    notifyMentions(me, issue, body, mentionedUserIds(c.body));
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
    const body = z.object({ target: z.string(), kind: z.enum(['blocks', 'blocked_by', 'relates', 'duplicates', 'duplicated_by']) }).parse(req.body);
    let target: IssueRow;
    try {
      target = loadIssue(me, body.target).issue;
    } catch (e) {
      // Hidden projects answer 404 too, so this doesn't reveal whether the issue exists.
      if (e instanceof HttpError && e.status === 404) throw new HttpError(404, `Issue ${body.target} not found`);
      throw e;
    }
    if (target.id === issue.id) throw new HttpError(400, 'Cannot link an issue to itself');
    // Inverse kinds are stored as the forward kind from the other side, so both issues show the link.
    const [src, dst, kind] =
      body.kind === 'blocked_by' ? [target.id, issue.id, 'blocks'] : body.kind === 'duplicated_by' ? [target.id, issue.id, 'duplicates'] : [issue.id, target.id, body.kind];
    // 'relates' has no direction: B relates A already covers A relates B.
    const exists = get(
      `SELECT 1 FROM issue_links WHERE kind = ? AND ((source_id = ? AND target_id = ?) OR (? = 'relates' AND source_id = ? AND target_id = ?))`,
      [kind, src, dst, kind, dst, src],
    );
    // OR IGNORE stays as a backstop for the UNIQUE constraint, should the check and insert ever drift apart.
    if (!exists) run('INSERT OR IGNORE INTO issue_links (id, source_id, target_id, kind, created_at) VALUES (?, ?, ?, ?, ?)', [id(), src, dst, kind, now()]);
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [] });
    if (target.project_id !== issue.project_id) bus.publish({ type: 'issue.updated', projectId: target.project_id, issueId: target.id, actorId: me.id, changes: [] });
    return { ok: true, created: !exists };
  });
  app.delete<{ Params: { key: string; linkId: string } }>('/api/issues/:key/links/:linkId', async (req) => {
    const me = requireUser(req);
    const { issue } = loadIssue(me, req.params.key, 'member');
    const link = get<{ source_id: string; target_id: string }>('SELECT source_id, target_id FROM issue_links WHERE id = ? AND (source_id = ? OR target_id = ?)', [req.params.linkId, issue.id, issue.id]);
    if (!link) return { ok: true };
    run('DELETE FROM issue_links WHERE id = ?', [req.params.linkId]);
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: me.id, changes: [] });
    // Refresh the other side too, as linking does, so its open board/page drops the link.
    const other = get<{ id: string; project_id: string }>('SELECT id, project_id FROM issues WHERE id = ?', [link.source_id === issue.id ? link.target_id : link.source_id]);
    if (other && other.project_id !== issue.project_id) bus.publish({ type: 'issue.updated', projectId: other.project_id, issueId: other.id, actorId: me.id, changes: [] });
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
