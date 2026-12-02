import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.ts';
import { all, get, id, insert, now, run, tx, update } from '../db.ts';
import { HttpError, projectRole, requireProjectRole, requireUser, visibleProjectIds } from '../auth.ts';
import { requireProject, seedProject, type ProjectRow } from '../services/issues.ts';
import { bus } from '../events.ts';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const BG_PRESETS = ['sunrise', 'ocean', 'forest', 'grape', 'candy', 'slate', 'aurora', 'dusk', 'mint', 'ember', 'night', 'sand'];
const ASSET_MIME = /^image\/(png|jpe?g|gif|webp)$/;
const ASSET_MAX = 5 * 1024 * 1024;
const assetRef = /^image:[A-Za-z0-9_-]{6,64}$/;
const iconValue = z
  .string()
  .max(120)
  .refine((v) => /^emoji:\P{Cc}{1,16}$/u.test(v) || /^lucide:[A-Z][A-Za-z0-9]{0,59}$/.test(v) || /^bi:[a-z0-9][a-z0-9-]{0,59}$/.test(v) || assetRef.test(v), 'Invalid icon')
  .nullable();
const backgroundValue = z
  .string()
  .max(120)
  .refine((v) => BG_PRESETS.includes(v.replace(/^preset:/, '')) && v.startsWith('preset:') || /^color:#[0-9a-fA-F]{6}$/.test(v) || assetRef.test(v), 'Invalid background')
  .nullable();
const assetPath = (aid: string) => path.join(config.uploadsDir, `project-asset-${aid}`);

/** Project as returned to clients; secrets (webhook URL) are only shown to project admins. */
export function projectDTO(p: ProjectRow, role: string | null) {
  const { slack_webhook_url, ...rest } = p;
  return {
    ...rest,
    slack_events: JSON.parse(p.slack_events),
    source_project_ids: p.source_project_ids ? (JSON.parse(p.source_project_ids) as string[]) : null,
    slack_webhook_configured: !!slack_webhook_url,
    slack_webhook_url: role === 'admin' ? slack_webhook_url : undefined,
    my_role: role,
  };
}

export default async function projectRoutes(app: FastifyInstance) {
  app.get('/api/projects', async (req) => {
    const me = requireUser(req);
    const ids = visibleProjectIds(me);
    if (!ids.length) return [];
    const rows = all<ProjectRow & { open_count: number }>(
      `SELECT p.*, (SELECT COUNT(*) FROM issues i JOIN states s ON s.id = i.state_id
                    WHERE i.project_id = p.id AND s.category NOT IN ('completed','cancelled')) AS open_count
         FROM projects p WHERE p.id IN (${ids.map(() => '?').join(',')}) ORDER BY p.archived, p.name`,
      ids,
    );
    return rows.map((p) => ({ ...projectDTO(p, projectRole(me, p)), open_count: p.open_count }));
  });

  app.post('/api/projects', async (req) => {
    const me = requireUser(req);
    if (me.role === 'guest') throw new HttpError(403, 'Guests cannot create projects');
    const body = z
      .object({ name: z.string().min(1), key: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,9}$/, 'Key must be 2-10 letters/digits'), description: z.string().default(''), is_private: z.boolean().default(false), color: hex.optional() })
      .parse(req.body);
    const key = body.key.toUpperCase();
    if (get('SELECT 1 FROM projects WHERE key = ?', [key])) throw new HttpError(409, `Project key ${key} is taken`);
    const pid = id();
    tx(() => {
      insert('projects', { id: pid, key, name: body.name, description: body.description, is_private: body.is_private, color: body.color, lead_id: me.id, created_at: now() });
      run(`INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)`, [pid, me.id, now()]);
      seedProject(pid);
    });
    const p = requireProject(pid);
    return projectDTO(p, projectRole(me, p));
  });

  app.get<{ Params: { pid: string } }>('/api/projects/:pid', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    const role = requireProjectRole(me, p, 'viewer');
    return {
      ...projectDTO(p, role),
      // Workflow order: category first (backlog → cancelled), then position, the same way Settings shows it. A new
      // state gets the highest position, so ordering by position alone would put a new Backlog state after Done.
      states: all(
        `SELECT * FROM states WHERE project_id = ? ORDER BY CASE category WHEN 'backlog' THEN 0 WHEN 'unstarted' THEN 1 WHEN 'started' THEN 2 WHEN 'completed' THEN 3 ELSE 4 END, position`,
        [p.id],
      ),
      types: all('SELECT * FROM issue_types WHERE project_id = ? ORDER BY position', [p.id]),
      labels: all('SELECT * FROM labels WHERE project_id = ? ORDER BY name', [p.id]),
      cycles: all('SELECT * FROM cycles WHERE project_id = ? ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'planned\' THEN 1 ELSE 2 END, start_date DESC, created_at DESC', [p.id]),
      members: all(
        `SELECT u.id, u.name, u.email, u.color, u.avatar_url, u.role AS org_role, pm.role FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? ORDER BY u.name`,
        [p.id],
      ),
    };
  });

  app.patch<{ Params: { pid: string } }>('/api/projects/:pid', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'admin');
    const body = z
      .object({
        name: z.string().min(1),
        description: z.string(),
        color: hex,
        lead_id: z.string().nullable(),
        is_private: z.boolean(),
        archived: z.boolean(),
        estimate_scale: z.enum(['fibonacci', 'linear', 'tshirt', 'hours']),
        slack_webhook_url: z.url().nullable().or(z.literal('')),
        slack_channel_id: z.string().nullable(),
        slack_events: z.array(z.string()),
        repo_url: z.string().nullable(),
        repo_path: z.string().nullable(),
        default_branch: z.string().min(1),
        claude_instructions: z.string(),
        claude_min_role: z.enum(['admin', 'member']),
        claude_trigger_label_id: z.string().nullable(),
        claude_done_state_id: z.string().nullable(),
        claude_open_pr: z.boolean(),
        intake_enabled: z.boolean(),
        auto_archive_months: z.number().int().min(0).nullable(),
        source_project_ids: z.array(z.string()).nullable(),
        icon: iconValue,
        background: backgroundValue,
        dev_repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'Repository must be owner/name').nullable(),
        dev_sync_states: z.boolean(),
        dev_claude_review: z.boolean(),
        dev_state_pr_opened_id: z.string().nullable(),
        dev_state_pr_merged_id: z.string().nullable(),
        dev_state_pr_closed_id: z.string().nullable(),
      })
      .partial()
      .parse(req.body);
    const patch: Record<string, any> = { ...body };
    if (body.slack_webhook_url === '') patch.slack_webhook_url = null;
    if (body.repo_path && !body.repo_path.startsWith('/')) throw new HttpError(400, 'repo_path must be absolute');
    if (body.source_project_ids !== undefined) {
      const sources = (body.source_project_ids ?? []).map((s) => requireProject(s)).filter((s, i, a) => a.findIndex((x) => x.id === s.id) === i);
      if (sources.length && get('SELECT 1 FROM issues WHERE project_id = ?', [p.id])) throw new HttpError(400, 'Only a project without issues can become an aggregated board');
      for (const s of sources) {
        if (s.id === p.id) throw new HttpError(400, 'A board cannot include itself');
        if (s.source_project_ids) throw new HttpError(400, `${s.name} is itself an aggregated board`);
      }
      patch.source_project_ids = sources.length ? sources.map((s) => s.id) : null;
    }
    for (const f of ['dev_state_pr_opened_id', 'dev_state_pr_merged_id', 'dev_state_pr_closed_id'] as const) {
      const v = body[f];
      if (v && !get('SELECT 1 FROM states WHERE id = ? AND project_id = ?', [v, p.id])) throw new HttpError(400, `Unknown state for ${f}`);
    }
    for (const f of ['icon', 'background'] as const) {
      const v = body[f];
      if (v && v.startsWith('image:') && !get('SELECT 1 FROM project_assets WHERE id = ? AND project_id = ?', [v.slice(6), p.id])) throw new HttpError(400, `Unknown ${f} image`);
    }
    update('projects', p.id, patch);
    bus.publish({ type: 'project.updated', projectId: p.id });
    const np = requireProject(p.id);
    return projectDTO(np, projectRole(me, np));
  });

  // ---- Appearance assets (uploaded project icon / board background images) ----
  app.post<{ Params: { pid: string }; Querystring: { kind?: string } }>('/api/projects/:pid/assets', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'admin');
    const kind = req.query.kind === 'background' ? 'background' : 'icon';
    const file = await req.file({ limits: { fileSize: ASSET_MAX } });
    if (!file) throw new HttpError(400, 'No file');
    if (!ASSET_MIME.test(file.mimetype)) {
      file.file.resume();
      throw new HttpError(400, 'Use a PNG, JPEG, GIF or WebP image');
    }
    const aid = id();
    const dest = assetPath(aid);
    await pipeline(file.file, fs.createWriteStream(dest));
    if (file.file.truncated) {
      fs.rmSync(dest, { force: true });
      throw new HttpError(413, 'Image too large (max 5 MB)');
    }
    insert('project_assets', { id: aid, project_id: p.id, kind, mime: file.mimetype, size: fs.statSync(dest).size, uploader_id: me.id, created_at: now() });
    return { id: aid, ref: `image:${aid}`, url: `/api/project-assets/${aid}` };
  });

  app.get<{ Params: { id: string } }>('/api/project-assets/:id', async (req, reply) => {
    const me = requireUser(req);
    const a = get<{ id: string; project_id: string; mime: string }>('SELECT * FROM project_assets WHERE id = ?', [req.params.id]);
    if (!a || !visibleProjectIds(me).includes(a.project_id) || !fs.existsSync(assetPath(a.id))) throw new HttpError(404, 'Not found');
    reply.header('content-type', a.mime);
    reply.header('cache-control', 'private, max-age=31536000, immutable');
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(fs.createReadStream(assetPath(a.id)));
  });

  app.delete<{ Params: { pid: string } }>('/api/projects/:pid', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'admin');
    const assets = all<{ id: string }>('SELECT id FROM project_assets WHERE project_id = ?', [p.id]);
    run('DELETE FROM projects WHERE id = ?', [p.id]);
    for (const a of assets) fs.rmSync(assetPath(a.id), { force: true });
    return { ok: true };
  });

  // ---- Members ----
  app.put<{ Params: { pid: string; uid: string } }>('/api/projects/:pid/members/:uid', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'admin');
    const { role } = z.object({ role: z.enum(['admin', 'member', 'viewer']) }).parse(req.body);
    if (!get('SELECT 1 FROM users WHERE id = ?', [req.params.uid])) throw new HttpError(404, 'User not found');
    run(
      `INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`,
      [p.id, req.params.uid, role, now()],
    );
    bus.publish({ type: 'project.updated', projectId: p.id });
    return { ok: true };
  });

  app.delete<{ Params: { pid: string; uid: string } }>('/api/projects/:pid/members/:uid', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'admin');
    run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', [p.id, req.params.uid]);
    bus.publish({ type: 'project.updated', projectId: p.id });
    return { ok: true };
  });

  // ---- States / issue types / labels share the same CRUD shape ----
  const sub = <S extends z.ZodObject<any>>(path: string, table: string, schema: S, minRole: 'admin' | 'member') => {
    app.post<{ Params: { pid: string } }>(`/api/projects/:pid/${path}`, async (req) => {
      const me = requireUser(req);
      const p = requireProject(req.params.pid);
      requireProjectRole(me, p, minRole);
      const body = schema.parse(req.body) as Record<string, any>;
      const extra: Record<string, any> = {};
      if (table !== 'labels') {
        extra.position = body.position ?? (get<{ m: number | null }>(`SELECT MAX(position) m FROM ${table} WHERE project_id = ?`, [p.id])?.m ?? 0) + 1;
      }
      try {
        const row = insert(table, { id: id(), project_id: p.id, ...body, ...extra });
        bus.publish({ type: 'project.updated', projectId: p.id });
        return row;
      } catch (e: any) {
        if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'That name already exists');
        throw e;
      }
    });
    app.patch<{ Params: { pid: string; id: string } }>(`/api/projects/:pid/${path}/:id`, async (req) => {
      const me = requireUser(req);
      const p = requireProject(req.params.pid);
      requireProjectRole(me, p, minRole);
      if (!get(`SELECT 1 FROM ${table} WHERE id = ? AND project_id = ?`, [req.params.id, p.id])) throw new HttpError(404, 'Not found');
      // partial() still fills in the schema's defaults (icon, is_epic, is_subtask), which would reset every field
      // the request did not mention. Only write the keys that were actually sent.
      const sent = (req.body ?? {}) as Record<string, unknown>;
      const parsed = schema.partial().parse(sent) as Record<string, any>;
      update(table, req.params.id, Object.fromEntries(Object.entries(parsed).filter(([k]) => k in sent)));
      bus.publish({ type: 'project.updated', projectId: p.id });
      return get(`SELECT * FROM ${table} WHERE id = ?`, [req.params.id]);
    });
    app.delete<{ Params: { pid: string; id: string }; Querystring: { moveTo?: string } }>(`/api/projects/:pid/${path}/:id`, async (req) => {
      const me = requireUser(req);
      const p = requireProject(req.params.pid);
      requireProjectRole(me, p, minRole);
      if (table === 'states') {
        const moveTo = req.query.moveTo;
        const inUse = get<{ n: number }>('SELECT COUNT(*) n FROM issues WHERE state_id = ?', [req.params.id])!.n;
        if (inUse) {
          if (!moveTo || !get('SELECT 1 FROM states WHERE id = ? AND project_id = ? AND id != ?', [moveTo, p.id, req.params.id]))
            throw new HttpError(400, `${inUse} issues use this state; pass ?moveTo=<stateId>`);
          run('UPDATE issues SET state_id = ? WHERE state_id = ?', [moveTo, req.params.id]);
        }
        if (get<{ n: number }>('SELECT COUNT(*) n FROM states WHERE project_id = ?', [p.id])!.n <= 1) throw new HttpError(400, 'A project needs at least one state');
      }
      run(`DELETE FROM ${table} WHERE id = ? AND project_id = ?`, [req.params.id, p.id]);
      bus.publish({ type: 'project.updated', projectId: p.id });
      return { ok: true };
    });
  };

  sub('states', 'states', z.object({ name: z.string().min(1), color: hex, category: z.enum(['backlog', 'unstarted', 'started', 'completed', 'cancelled']), position: z.number().optional() }), 'admin');
  sub('types', 'issue_types', z.object({ name: z.string().min(1), color: hex, icon: z.string().default('task'), is_epic: z.boolean().default(false), is_subtask: z.boolean().default(false), position: z.number().optional() }), 'admin');
  sub('labels', 'labels', z.object({ name: z.string().min(1), color: hex }), 'member');

  // ---- Cycles (sprints) ----
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/cycles', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'member');
    const body = z.object({ name: z.string().min(1).optional(), goal: z.string().default(''), start_date: z.string().nullable().optional(), end_date: z.string().nullable().optional() }).parse(req.body);
    const n = get<{ n: number }>('SELECT COUNT(*) n FROM cycles WHERE project_id = ?', [p.id])!.n + 1;
    const row = insert('cycles', { id: id(), project_id: p.id, name: body.name ?? `${p.key} Sprint ${n}`, goal: body.goal, start_date: body.start_date ?? null, end_date: body.end_date ?? null, status: 'planned', created_at: now() });
    bus.publish({ type: 'cycle.updated', projectId: p.id, cycleId: row.id });
    return row;
  });

  app.patch<{ Params: { pid: string; cid: string } }>('/api/projects/:pid/cycles/:cid', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'member');
    const body = z.object({ name: z.string().min(1), goal: z.string(), start_date: z.string().nullable(), end_date: z.string().nullable() }).partial().parse(req.body);
    update('cycles', req.params.cid, body);
    bus.publish({ type: 'cycle.updated', projectId: p.id, cycleId: req.params.cid });
    return get('SELECT * FROM cycles WHERE id = ?', [req.params.cid]);
  });

  app.post<{ Params: { pid: string; cid: string } }>('/api/projects/:pid/cycles/:cid/start', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'member');
    if (get(`SELECT 1 FROM cycles WHERE project_id = ? AND status = 'active'`, [p.id])) throw new HttpError(409, 'Another sprint is already active. Complete it first.');
    const c = get<{ start_date: string | null; end_date: string | null }>('SELECT * FROM cycles WHERE id = ? AND project_id = ?', [req.params.cid, p.id]);
    if (!c) throw new HttpError(404, 'Sprint not found');
    const today = new Date().toISOString().slice(0, 10);
    update('cycles', req.params.cid, { status: 'active', start_date: c.start_date ?? today, end_date: c.end_date ?? new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10) });
    bus.publish({ type: 'cycle.updated', projectId: p.id, cycleId: req.params.cid });
    return get('SELECT * FROM cycles WHERE id = ?', [req.params.cid]);
  });

  /** Complete a sprint; unfinished issues move to `moveTo` (another sprint id) or back to the backlog. */
  app.post<{ Params: { pid: string; cid: string } }>('/api/projects/:pid/cycles/:cid/complete', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'member');
    const { moveTo } = z.object({ moveTo: z.string().nullable().default(null) }).parse(req.body ?? {});
    tx(() => {
      run(
        `UPDATE issues SET cycle_id = ? WHERE cycle_id = ? AND state_id IN (SELECT id FROM states WHERE category NOT IN ('completed','cancelled'))`,
        [moveTo, req.params.cid],
      );
      update('cycles', req.params.cid, { status: 'completed', completed_at: now() });
    });
    bus.publish({ type: 'cycle.updated', projectId: p.id, cycleId: req.params.cid });
    return { ok: true };
  });

  app.delete<{ Params: { pid: string; cid: string } }>('/api/projects/:pid/cycles/:cid', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'admin');
    run('DELETE FROM cycles WHERE id = ? AND project_id = ?', [req.params.cid, p.id]);
    bus.publish({ type: 'cycle.updated', projectId: p.id, cycleId: req.params.cid });
    return { ok: true };
  });

  /** Sprint report: scope, completion and a daily burndown in estimate points. */
  app.get<{ Params: { pid: string; cid: string } }>('/api/projects/:pid/cycles/:cid/report', async (req) => {
    const me = requireUser(req);
    const p = requireProject(req.params.pid);
    requireProjectRole(me, p, 'viewer');
    const c = get<{ start_date: string | null; end_date: string | null; completed_at: string | null }>('SELECT * FROM cycles WHERE id = ? AND project_id = ?', [req.params.cid, p.id]);
    if (!c) throw new HttpError(404, 'Sprint not found');
    const issues = all<{ estimate: number | null; completed_at: string | null; category: string }>(
      `SELECT i.estimate, i.completed_at, s.category FROM issues i JOIN states s ON s.id = i.state_id WHERE i.cycle_id = ?`,
      [req.params.cid],
    );
    const pts = (i: { estimate: number | null }) => i.estimate ?? 0;
    const total = issues.reduce((a, i) => a + pts(i), 0);
    const done = issues.filter((i) => i.category === 'completed');
    const days: { date: string; remaining: number; ideal: number }[] = [];
    if (c.start_date && c.end_date) {
      const start = new Date(c.start_date + 'T00:00:00Z');
      const end = new Date(c.end_date + 'T00:00:00Z');
      const span = Math.max(1, Math.round((+end - +start) / 86400_000));
      const today = new Date().toISOString().slice(0, 10);
      for (let d = 0; d <= span; d++) {
        const date = new Date(+start + d * 86400_000).toISOString().slice(0, 10);
        const ideal = Math.round((total - (total * d) / span) * 10) / 10;
        if (date > today && !c.completed_at) {
          days.push({ date, remaining: NaN, ideal });
          continue;
        }
        const burned = issues.filter((i) => i.category === 'completed' && i.completed_at && i.completed_at.slice(0, 10) <= date).reduce((a, i) => a + pts(i), 0);
        days.push({ date, remaining: total - burned, ideal });
      }
    }
    return {
      total_issues: issues.length,
      done_issues: done.length,
      total_points: total,
      done_points: done.reduce((a, i) => a + pts(i), 0),
      burndown: days.map((d) => ({ ...d, remaining: Number.isNaN(d.remaining) ? null : d.remaining })),
    };
  });
}
