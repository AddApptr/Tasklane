import { all, get, id, insert, now, run, tx, update } from '../db.ts';
import type { User } from '../auth.ts';
import { createIssue, getProject, type Priority } from './issues.ts';
import { adfToMarkdown } from './adf.ts';

export interface JiraImportOptions {
  site: string;
  email: string;
  apiToken: string;
  projectKeys: string[];
  includeDone?: boolean;
  /** Also refresh issues imported earlier whose Jira copy changed since (Jira wins). */
  updateExisting?: boolean;
  createdBy: User;
}

/** Accepts "acme", "acme.atlassian.net" or a full URL. */
export function normalizeJiraSite(site: string): string {
  let s = site.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(s)) s = s.includes('.') ? `https://${s}` : `https://${s}.atlassian.net`;
  const u = new URL(s);
  return `${u.protocol}//${u.host}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function jiraClient(site: string, email: string, apiToken: string) {
  const base = normalizeJiraSite(site);
  const auth = 'Basic ' + Buffer.from(`${email}:${apiToken}`).toString('base64');
  return async function jira<T = any>(path: string, init: { method?: string; body?: any } = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(base + path, {
        method: init.method ?? 'GET',
        headers: { authorization: auth, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
        body: init.body ? JSON.stringify(init.body) : undefined,
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 6) {
        const retry = Number(res.headers.get('retry-after'));
        await sleep((Number.isFinite(retry) && retry > 0 ? retry : 2 ** attempt) * 1000);
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        if (res.status === 401) throw new Error('Jira rejected the credentials (check email + API token)');
        throw new Error(`Jira ${init.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 300)}`);
      }
      return (await res.json()) as T;
    }
  };
}

export async function listJiraProjects(site: string, email: string, apiToken: string) {
  const jira = jiraClient(site, email, apiToken);
  const out: { key: string; name: string }[] = [];
  for (let startAt = 0; ; ) {
    const page = await jira<{ values: { key: string; name: string }[]; isLast: boolean }>(`/rest/api/3/project/search?maxResults=50&startAt=${startAt}`);
    out.push(...page.values.map((p) => ({ key: p.key, name: p.name })));
    if (page.isLast || !page.values.length) return out;
    startAt += page.values.length;
  }
}

const LABEL_COLORS = ['#6366f1', '#ec4899', '#14b8a6', '#f59e0b', '#8b5cf6', '#ef4444', '#0ea5e9', '#22c55e', '#f97316', '#84cc16', '#06b6d4', '#a855f7'];
const CATEGORY_COLORS: Record<string, string> = { backlog: '#94a3b8', unstarted: '#64748b', started: '#f59e0b', completed: '#22c55e', cancelled: '#ef4444' };
const CATEGORY_ORDER = ['backlog', 'unstarted', 'started', 'completed', 'cancelled'];
const TYPE_COLORS: Record<string, string> = { epic: '#a855f7', bug: '#ef4444', story: '#22c55e', task: '#3b82f6', subtask: '#06b6d4' };

function stateCategory(name: string, jiraCategory: string): string {
  const n = name.toLowerCase();
  if (jiraCategory === 'done') return /cancel|won.?t|reject|duplicate|invalid|obsolete/.test(n) ? 'cancelled' : 'completed';
  if (jiraCategory === 'indeterminate') return 'started';
  return n.includes('backlog') ? 'backlog' : 'unstarted';
}

function mapPriority(name: string | undefined): Priority {
  const n = (name ?? '').toLowerCase();
  if (/highest|blocker/.test(n)) return 'urgent';
  if (/high|critical|major/.test(n)) return 'high';
  if (/medium|normal/.test(n)) return 'medium';
  if (/low|minor|trivial/.test(n)) return 'low';
  return 'none';
}

function typeIcon(name: string, isEpic: boolean, isSubtask: boolean) {
  if (isEpic) return 'epic';
  if (isSubtask) return 'subtask';
  const n = name.toLowerCase();
  if (n.includes('bug')) return 'bug';
  if (n.includes('story')) return 'story';
  return 'task';
}

const dateOnly = (s: string | null | undefined) => (s ? s.slice(0, 10) : null);
const iso = (s: string | null | undefined) => (s ? new Date(s).toISOString() : null);

export async function runJiraImport(jobId: string, opts: JiraImportOptions) {
  const jira = jiraClient(opts.site, opts.email, opts.apiToken);
  const logLines: string[] = [];
  const log = (line: string) => {
    logLines.push(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
    run('UPDATE import_jobs SET log = ? WHERE id = ?', [logLines.slice(-500).join('\n'), jobId]);
  };
  const progress = (text: string) => run('UPDATE import_jobs SET progress = ? WHERE id = ?', [text, jobId]);
  run(`UPDATE import_jobs SET status = 'running' WHERE id = ?`, [jobId]);

  try {
    const fields = await jira<{ id: string; name: string; schema?: { custom?: string } }[]>('/rest/api/3/field');
    const pointFields = fields.filter((f) => /^story ?points?( estimate)?$/i.test(f.name) || f.name === 'Story point estimate').map((f) => f.id);
    const sprintField = fields.find((f) => f.schema?.custom?.endsWith('gh-sprint'))?.id ?? fields.find((f) => f.name === 'Sprint')?.id;
    log(`Story point fields: ${pointFields.join(', ') || 'none'}; sprint field: ${sprintField ?? 'none'}`);

    const users = new UserMapper();
    let failures = 0;
    for (const key of opts.projectKeys.map((k) => k.trim().toUpperCase()).filter(Boolean)) {
      failures += await importProject(jira, key, { ...opts, pointFields, sprintField, users, log, progress });
    }
    run(`UPDATE import_jobs SET status = 'succeeded', finished_at = ? WHERE id = ?`, [now(), jobId]);
    log(`Done${failures ? ` with ${failures} issue(s) skipped because of errors` : ''}`);
  } catch (e: any) {
    log(`Import failed: ${e?.message ?? e}`);
    run(`UPDATE import_jobs SET status = 'failed', finished_at = ? WHERE id = ?`, [now(), jobId]);
  }
}

/** Jira accountId → Tasklane user id, creating inactive placeholders for unknown people. */
class UserMapper {
  cache = new Map<string, string>();

  resolve(u: { accountId: string; displayName?: string; emailAddress?: string; accountType?: string } | null | undefined): string | null {
    if (!u?.accountId) return null;
    const hit = this.cache.get(u.accountId);
    if (hit && !u.emailAddress) return hit;
    if (hit) {
      // A placeholder may have been created from a reference without an email; upgrade it now.
      const real = get<{ id: string }>('SELECT id FROM users WHERE email = ?', [u.emailAddress!]);
      if (real && real.id !== hit) {
        this.cache.set(u.accountId, real.id);
        return real.id;
      }
      run(`UPDATE users SET email = ?, name = COALESCE(?, name) WHERE id = ? AND email LIKE '%@jira.invalid'`, [u.emailAddress!, u.displayName ?? null, hit]);
      return hit;
    }
    let row =
      (u.emailAddress ? get<{ id: string }>('SELECT id FROM users WHERE email = ?', [u.emailAddress]) : undefined) ??
      get<{ id: string }>('SELECT id FROM users WHERE jira_account_id = ?', [u.accountId]);
    if (row) {
      run('UPDATE users SET jira_account_id = COALESCE(jira_account_id, ?) WHERE id = ?', [u.accountId, row.id]);
    } else {
      const uid = id();
      insert('users', {
        id: uid,
        email: u.emailAddress ?? `${u.accountId.replace(/[^A-Za-z0-9._-]/g, '_')}@jira.invalid`,
        name: u.displayName ?? 'Jira user',
        role: 'member',
        color: LABEL_COLORS[this.cache.size % LABEL_COLORS.length],
        jira_account_id: u.accountId,
        active: 0,
        created_at: now(),
      });
      row = { id: uid };
    }
    this.cache.set(u.accountId, row.id);
    return row.id;
  }
}

interface Ctx extends JiraImportOptions {
  pointFields: string[];
  sprintField?: string;
  users: UserMapper;
  log: (s: string) => void;
  progress: (s: string) => void;
}

async function importProject(jira: ReturnType<typeof jiraClient>, key: string, ctx: Ctx): Promise<number> {
  const jp = await jira<any>(`/rest/api/3/project/${encodeURIComponent(key)}?expand=description,lead,issueTypes`);
  let project = getProject(key);
  const projectId = project?.id ?? id();

  // ---- Project, states, issue types ----
  const statusGroups = await jira<{ statuses: { name: string; statusCategory: { key: string } }[] }[]>(`/rest/api/3/project/${encodeURIComponent(key)}/statuses`);
  const statuses: { name: string; category: string }[] = [];
  for (const g of statusGroups)
    for (const s of g.statuses)
      if (!statuses.some((x) => x.name.toLowerCase() === s.name.toLowerCase())) statuses.push({ name: s.name, category: stateCategory(s.name, s.statusCategory?.key) });
  // Stable sort: Jira order within each category, categories in workflow order.
  statuses.sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));

  tx(() => {
    if (!project) {
      insert('projects', {
        id: projectId,
        key,
        name: jp.name,
        description: typeof jp.description === 'string' ? jp.description : '',
        lead_id: ctx.users.resolve(jp.lead),
        is_private: !!jp.isPrivate,
        created_at: now(),
      });
      run(`INSERT OR IGNORE INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)`, [projectId, ctx.createdBy.id, now()]);
      ctx.log(`${key}: created project "${jp.name}"`);
    } else {
      ctx.log(`${key}: project exists, importing new issues${ctx.updateExisting ? ' and updating changed ones' : ' only'}`);
    }
    const existingStates = all<{ name: string }>('SELECT name FROM states WHERE project_id = ?', [projectId]).map((s) => s.name.toLowerCase());
    let pos = all('SELECT 1 FROM states WHERE project_id = ?', [projectId]).length;
    for (const s of statuses) {
      if (existingStates.includes(s.name.toLowerCase())) continue;
      insert('states', { id: id(), project_id: projectId, name: s.name, color: CATEGORY_COLORS[s.category], category: s.category, position: pos++ });
    }
    if (!statuses.length && !existingStates.length) {
      insert('states', { id: id(), project_id: projectId, name: 'To Do', color: CATEGORY_COLORS.unstarted, category: 'unstarted', position: 0 });
      insert('states', { id: id(), project_id: projectId, name: 'Done', color: CATEGORY_COLORS.completed, category: 'completed', position: 1 });
    }
    const existingTypes = all<{ name: string }>('SELECT name FROM issue_types WHERE project_id = ?', [projectId]).map((t) => t.name.toLowerCase());
    let tpos = existingTypes.length;
    for (const t of jp.issueTypes ?? []) {
      if (existingTypes.includes(String(t.name).toLowerCase())) continue;
      const isEpic = t.hierarchyLevel === 1;
      const icon = typeIcon(t.name, isEpic, !!t.subtask);
      insert('issue_types', { id: id(), project_id: projectId, name: t.name, icon, color: TYPE_COLORS[icon] ?? '#3b82f6', is_epic: isEpic, is_subtask: !!t.subtask, position: tpos++ });
    }
  });
  project = getProject(projectId)!;

  const stateByName = new Map(all<{ id: string; name: string; category: string }>('SELECT id, name, category FROM states WHERE project_id = ?', [projectId]).map((s) => [s.name.toLowerCase(), s]));
  const typeByName = new Map(all<{ id: string; name: string }>('SELECT id, name FROM issue_types WHERE project_id = ?', [projectId]).map((t) => [t.name.toLowerCase(), t.id]));
  const labelByName = new Map(all<{ id: string; name: string }>('SELECT id, name FROM labels WHERE project_id = ?', [projectId]).map((l) => [l.name.toLowerCase(), l.id]));
  const cycleByJiraId = new Map<string, string>();
  const fallbackState = [...stateByName.values()].find((s) => s.category === 'unstarted') ?? [...stateByName.values()][0];

  const labelId = (name: string) => {
    const k = name.toLowerCase();
    let lid = labelByName.get(k);
    if (!lid) {
      lid = id();
      insert('labels', { id: lid, project_id: projectId, name, color: LABEL_COLORS[labelByName.size % LABEL_COLORS.length] });
      labelByName.set(k, lid);
    }
    return lid;
  };

  const cycleId = (s: { id: number | string; name: string; state?: string; startDate?: string; endDate?: string; completeDate?: string; goal?: string }) => {
    const jid = String(s.id);
    let cid = cycleByJiraId.get(jid);
    if (cid) return cid;
    cid = get<{ id: string }>('SELECT id FROM cycles WHERE project_id = ? AND name = ?', [projectId, s.name])?.id;
    if (!cid) {
      cid = id();
      const status = s.state === 'active' ? 'active' : s.state === 'closed' ? 'completed' : 'planned';
      // Only one active sprint per project is allowed in Tasklane.
      const finalStatus = status === 'active' && get(`SELECT 1 FROM cycles WHERE project_id = ? AND status = 'active'`, [projectId]) ? 'planned' : status;
      insert('cycles', {
        id: cid,
        project_id: projectId,
        name: s.name,
        goal: s.goal ?? '',
        status: finalStatus,
        start_date: dateOnly(s.startDate),
        end_date: dateOnly(s.endDate),
        completed_at: iso(s.completeDate),
        created_at: iso(s.startDate) ?? now(),
      });
    }
    cycleByJiraId.set(jid, cid);
    return cid;
  };

  // ---- Fetch all issues ----
  const wanted = ['summary', 'description', 'issuetype', 'status', 'priority', 'assignee', 'reporter', 'labels', 'components', 'parent', 'created', 'updated', 'duedate', 'resolutiondate', 'issuelinks', 'comment', ...ctx.pointFields, ...(ctx.sprintField ? [ctx.sprintField] : [])];
  const jql = `project = "${key}"${ctx.includeDone === false ? ' AND statusCategory != Done' : ''} ORDER BY created ASC`;
  const issues: any[] = [];
  for (let token: string | undefined; ; ) {
    const page = await jira<{ issues: any[]; nextPageToken?: string; isLast?: boolean }>('/rest/api/3/search/jql', {
      method: 'POST',
      body: { jql, fields: wanted, maxResults: 100, ...(token ? { nextPageToken: token } : {}) },
    });
    issues.push(...page.issues);
    ctx.progress(`${key}: fetched ${issues.length} issues`);
    if (page.isLast || !page.nextPageToken || !page.issues.length) break;
    token = page.nextPageToken;
  }
  ctx.log(`${key}: ${issues.length} issues found in Jira`);

  // ---- Pass 1: create issues ----
  const jiraKeyToId = new Map<string, string>(
    all<{ id: string; external_key: string }>('SELECT id, external_key FROM issues WHERE project_id = ? AND external_key IS NOT NULL', [projectId]).map((r) => [r.external_key, r.id]),
  );
  const created: { issueId: string; raw: any }[] = [];
  const updated: { issueId: string; raw: any }[] = [];
  let skippedLocal = 0;
  let failures = 0;
  let n = 0;
  for (const raw of issues) {
    n++;
    if (n % 25 === 0) ctx.progress(`${key}: ${n}/${issues.length} issues`);
    const existingId = jiraKeyToId.get(raw.key);
    if (existingId) {
      if (!ctx.updateExisting) continue;
      try {
        const res = updateFromJira(existingId, raw, ctx, { stateByName, typeByName, fallbackState, labelId, cycleId });
        if (res === 'updated') updated.push({ issueId: existingId, raw });
        else if (res === 'local-newer') skippedLocal++;
      } catch (e: any) {
        failures++;
        ctx.log(`${raw.key}: update skipped (${e?.message ?? e})`);
      }
      continue;
    }
    try {
      const f = raw.fields ?? {};
      const state = stateByName.get(String(f.status?.name ?? '').toLowerCase()) ?? fallbackState;
      const labels = [...(f.labels ?? []), ...(f.components ?? []).map((c: any) => c.name)].filter(Boolean).map(labelId);
      const points = ctx.pointFields.map((pf) => f[pf]).find((v) => typeof v === 'number');
      const sprints: any[] = ctx.sprintField && Array.isArray(f[ctx.sprintField]) ? f[ctx.sprintField] : [];
      const lastSprint = sprints.length ? sprints[sprints.length - 1] : null;
      const assignee = ctx.users.resolve(f.assignee);
      const issue = tx(() => {
        // Renumbering below can jump ahead of the sequence; resync so createIssue never collides.
        run('UPDATE projects SET issue_seq = (SELECT COALESCE(MAX(number), 0) FROM issues WHERE project_id = ?) WHERE id = ?', [projectId, projectId]);
        const row = createIssue(
          null,
          projectId,
          {
            title: String(f.summary ?? raw.key).slice(0, 500),
            description: adfToMarkdown(f.description),
            type_id: typeByName.get(String(f.issuetype?.name ?? '').toLowerCase()) ?? null,
            state_id: state.id,
            priority: mapPriority(f.priority?.name),
            estimate: points ?? null,
            due_date: dateOnly(f.duedate),
            cycle_id: lastSprint ? cycleId(lastSprint) : null,
            assignee_ids: assignee ? [assignee] : [],
            label_ids: labels,
            reporter_id: ctx.users.resolve(f.reporter),
            external_key: raw.key,
            created_at: iso(f.created) ?? now(),
          },
          { silent: true },
        );
        // Keep Jira's number (CORE-123 stays CORE-123) when it is free.
        const jiraNumber = Number(String(raw.key).split('-').pop());
        if (Number.isInteger(jiraNumber) && !get('SELECT 1 FROM issues WHERE project_id = ? AND number = ? AND id != ?', [projectId, jiraNumber, row.id])) {
          run('UPDATE issues SET number = ? WHERE id = ?', [jiraNumber, row.id]);
        }
        update('issues', row.id, {
          updated_at: iso(f.updated) ?? row.updated_at,
          completed_at: ['completed', 'cancelled'].includes(state.category) ? (iso(f.resolutiondate) ?? iso(f.updated) ?? row.created_at) : null,
        });
        insert('activities', { id: id(), issue_id: row.id, actor_id: null, field: 'imported', new_value: raw.key, created_at: now() });
        return row;
      });
      jiraKeyToId.set(raw.key, issue.id);
      created.push({ issueId: issue.id, raw });
    } catch (e: any) {
      failures++;
      ctx.log(`${raw.key}: skipped (${e?.message ?? e})`);
    }
  }
  run('UPDATE projects SET issue_seq = (SELECT COALESCE(MAX(number), 0) FROM issues WHERE project_id = ?) WHERE id = ?', [projectId, projectId]);

  // ---- Pass 2: hierarchy, links, comments ----
  const toLink = [...created, ...updated];
  n = 0;
  for (const { issueId, raw } of toLink) {
    n++;
    if (n % 25 === 0) ctx.progress(`${key}: linking & comments ${n}/${toLink.length}`);
    try {
      const f = raw.fields ?? {};
      const parentId = f.parent?.key ? jiraKeyToId.get(f.parent.key) : undefined;
      if (parentId && parentId !== issueId) run('UPDATE issues SET parent_id = ? WHERE id = ?', [parentId, issueId]);
      else if (!f.parent && updated.some((u) => u.issueId === issueId)) run('UPDATE issues SET parent_id = NULL WHERE id = ?', [issueId]);

      for (const link of f.issuelinks ?? []) {
        const other = link.outwardIssue ?? link.inwardIssue;
        const otherId = other?.key ? jiraKeyToId.get(other.key) : undefined;
        if (!otherId) continue;
        const name = String(link.type?.name ?? '').toLowerCase();
        const kind = name.includes('block') ? 'blocks' : name.includes('duplicate') ? 'duplicates' : 'relates';
        // outwardIssue present: this issue "blocks"/"duplicates" the other one.
        const [src, dst] = link.outwardIssue ? [issueId, otherId] : [otherId, issueId];
        run('INSERT OR IGNORE INTO issue_links (id, source_id, target_id, kind, created_at) VALUES (?, ?, ?, ?, ?)', [id(), src, dst, kind, now()]);
      }

      let comments: any[] = f.comment?.comments ?? [];
      if ((f.comment?.total ?? 0) > comments.length) {
        comments = [];
        for (let startAt = 0; ; ) {
          const page = await jira<{ comments: any[]; total: number }>(`/rest/api/3/issue/${encodeURIComponent(raw.key)}/comment?startAt=${startAt}&maxResults=100&orderBy=created`);
          comments.push(...page.comments);
          startAt += page.comments.length;
          if (!page.comments.length || startAt >= page.total) break;
        }
      }
      tx(() => {
        for (const c of comments) {
          const body = adfToMarkdown(c.body);
          if (!body) continue;
          // Re-syncs: a Jira comment is identified by its creation time; refresh edited ones instead of duplicating.
          const prev = get<{ id: string; body: string }>(`SELECT id, body FROM comments WHERE issue_id = ? AND source = 'jira' AND created_at = ?`, [issueId, iso(c.created)]);
          if (prev) {
            if (prev.body !== body) run('UPDATE comments SET body = ?, updated_at = ? WHERE id = ?', [body, iso(c.updated) ?? now(), prev.id]);
            continue;
          }
          insert('comments', { id: id(), issue_id: issueId, author_id: ctx.users.resolve(c.author), body, source: 'jira', created_at: iso(c.created) ?? now(), updated_at: iso(c.updated) ?? iso(c.created) ?? now() });
        }
      });
    } catch (e: any) {
      ctx.log(`${raw.key}: links/comments partially imported (${e?.message ?? e})`);
    }
  }
  ctx.progress(`${key}: ${created.length} issues imported${ctx.updateExisting ? `, ${updated.length} updated` : ''}`);
  ctx.log(`${key}: imported ${created.length} issues, ${labelByName.size} labels, ${cycleByJiraId.size} sprints`);
  if (ctx.updateExisting) ctx.log(`${key}: updated ${updated.length} changed issues${updated.length ? ` (${updated.map((u) => u.raw.key).join(', ')})` : ''}${skippedLocal ? `; left ${skippedLocal} alone because they were edited in Tasklane after their last Jira change` : ''}`);
  return failures;
}

/**
 * Refresh an already-imported issue from its Jira copy when Jira changed it after Tasklane last did.
 * Imported issues carry Jira's `updated` as `updated_at`, and Tasklane edits stamp the wall clock,
 * so a local `updated_at` newer than Jira's means someone edited it here: leave it alone.
 */
function updateFromJira(
  issueId: string,
  raw: any,
  ctx: Ctx,
  m: {
    stateByName: Map<string, { id: string; category: string }>;
    typeByName: Map<string, string>;
    fallbackState: { id: string; category: string };
    labelId: (name: string) => string;
    cycleId: (s: any) => string;
  },
): 'updated' | 'unchanged' | 'local-newer' {
  const f = raw.fields ?? {};
  const jiraUpdated = iso(f.updated);
  const local = get<{ updated_at: string; completed_at: string | null }>('SELECT updated_at, completed_at FROM issues WHERE id = ?', [issueId])!;
  if (!jiraUpdated || jiraUpdated === local.updated_at) return 'unchanged';
  if (jiraUpdated < local.updated_at) return 'local-newer';

  const state = m.stateByName.get(String(f.status?.name ?? '').toLowerCase()) ?? m.fallbackState;
  const done = ['completed', 'cancelled'].includes(state.category);
  const points = ctx.pointFields.map((pf) => f[pf]).find((v) => typeof v === 'number');
  const sprints: any[] = ctx.sprintField && Array.isArray(f[ctx.sprintField]) ? f[ctx.sprintField] : [];
  const lastSprint = sprints.length ? sprints[sprints.length - 1] : null;
  const assignee = ctx.users.resolve(f.assignee);
  const reporter = ctx.users.resolve(f.reporter);
  const labels = [...new Set([...(f.labels ?? []), ...(f.components ?? []).map((c: any) => c.name)].filter(Boolean).map(m.labelId))];
  tx(() => {
    update('issues', issueId, {
      title: String(f.summary ?? raw.key).slice(0, 500),
      description: adfToMarkdown(f.description),
      type_id: m.typeByName.get(String(f.issuetype?.name ?? '').toLowerCase()) ?? null,
      state_id: state.id,
      priority: mapPriority(f.priority?.name),
      estimate: points ?? null,
      due_date: dateOnly(f.duedate),
      cycle_id: lastSprint ? m.cycleId(lastSprint) : null,
      reporter_id: reporter,
      updated_at: jiraUpdated,
      completed_at: done ? (local.completed_at ?? iso(f.resolutiondate) ?? jiraUpdated) : null,
    });
    run('DELETE FROM issue_assignees WHERE issue_id = ?', [issueId]);
    if (assignee) run('INSERT INTO issue_assignees (issue_id, user_id) VALUES (?, ?)', [issueId, assignee]);
    run('DELETE FROM issue_labels WHERE issue_id = ?', [issueId]);
    for (const l of labels) run('INSERT INTO issue_labels (issue_id, label_id) VALUES (?, ?)', [issueId, l]);
  });
  return 'updated';
}
