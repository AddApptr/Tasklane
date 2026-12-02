import { all, get, id, insert, now, run, tx, update } from '../db.ts';
import { bus } from '../events.ts';
import { emailNotification, textDiff, type EmailDetail } from './email.ts';
import { HttpError, type User } from '../auth.ts';

export const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface IssueRow {
  id: string;
  project_id: string;
  number: number;
  title: string;
  description: string;
  type_id: string | null;
  state_id: string;
  priority: Priority;
  estimate: number | null;
  reporter_id: string | null;
  parent_id: string | null;
  cycle_id: string | null;
  start_date: string | null;
  due_date: string | null;
  position: number;
  external_key: string | null;
  intake_status: 'pending' | 'accepted' | 'declined' | 'snoozed' | 'duplicate' | null;
  intake_source: string | null;
  snoozed_until: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  /** Epics only: their colour (#rrggbb); NULL = derived from the id. */
  color: string | null;
}

export interface ProjectRow {
  id: string;
  key: string;
  name: string;
  description: string;
  color: string;
  lead_id: string | null;
  is_private: number;
  archived: number;
  issue_seq: number;
  estimate_scale: string;
  slack_webhook_url: string | null;
  slack_channel_id: string | null;
  slack_events: string;
  repo_url: string | null;
  repo_path: string | null;
  default_branch: string;
  claude_instructions: string;
  claude_min_role: string;
  claude_trigger_label_id: string | null;
  claude_done_state_id: string | null;
  claude_open_pr: number;
  intake_enabled: number;
  auto_archive_months: number | null;
  /** JSON array of project ids when this project is an aggregated board. */
  source_project_ids: string | null;
  icon: string | null;
  background: string | null;
  /** Forgejo: repo suggested by "Create branch" (owner/name), and the state an issue moves to when its PR opens/merges/closes. */
  dev_repo: string | null;
  dev_sync_states: number;
  dev_state_pr_opened_id: string | null;
  dev_state_pr_merged_id: string | null;
  dev_state_pr_closed_id: string | null;
  /** Review newly opened pull requests with Claude (on the PR author's seat). */
  dev_claude_review: number;
  created_at: string;
}

export const DEFAULT_STATES = [
  { name: 'Backlog', color: '#94a3b8', category: 'backlog' },
  { name: 'To Do', color: '#64748b', category: 'unstarted' },
  { name: 'In Progress', color: '#f59e0b', category: 'started' },
  { name: 'In Review', color: '#8b5cf6', category: 'started' },
  { name: 'Done', color: '#22c55e', category: 'completed' },
  { name: 'Cancelled', color: '#ef4444', category: 'cancelled' },
] as const;

export const DEFAULT_TYPES = [
  { name: 'Task', icon: 'task', color: '#3b82f6', is_epic: 0, is_subtask: 0 },
  { name: 'Bug', icon: 'bug', color: '#ef4444', is_epic: 0, is_subtask: 0 },
  { name: 'Story', icon: 'story', color: '#22c55e', is_epic: 0, is_subtask: 0 },
  { name: 'Epic', icon: 'epic', color: '#a855f7', is_epic: 1, is_subtask: 0 },
  { name: 'Sub-task', icon: 'subtask', color: '#06b6d4', is_epic: 0, is_subtask: 1 },
] as const;

export function seedProject(projectId: string) {
  DEFAULT_STATES.forEach((s, i) => insert('states', { id: id(), project_id: projectId, ...s, position: i }));
  DEFAULT_TYPES.forEach((t, i) => insert('issue_types', { id: id(), project_id: projectId, ...t, position: i }));
  // Forgejo PR → state mapping by name (no "Pending" state by default, so merges don't move issues until one is set).
  run(
    `UPDATE projects SET
       dev_state_pr_opened_id = (SELECT id FROM states WHERE project_id = $p AND name = 'In Review' COLLATE NOCASE LIMIT 1),
       dev_state_pr_merged_id = (SELECT id FROM states WHERE project_id = $p AND name = 'Pending' COLLATE NOCASE LIMIT 1),
       dev_state_pr_closed_id = (SELECT id FROM states WHERE project_id = $p AND name = 'In Progress' COLLATE NOCASE LIMIT 1)
     WHERE id = $p`,
    { p: projectId },
  );
}

export function getProject(idOrKey: string): ProjectRow | undefined {
  return get<ProjectRow>('SELECT * FROM projects WHERE id = ? OR key = ? COLLATE NOCASE', [idOrKey, idOrKey]);
}

export function requireProject(idOrKey: string): ProjectRow {
  const p = getProject(idOrKey);
  if (!p) throw new HttpError(404, 'Project not found');
  return p;
}

/** Fully hydrated issue as returned by the API. */
export interface IssueDTO extends IssueRow {
  key: string;
  project_key: string;
  state: { id: string; name: string; color: string; category: string };
  type: { id: string; name: string; icon: string; color: string; is_epic: number } | null;
  assignee_ids: string[];
  label_ids: string[];
  module_ids: string[];
  /** The parent issue; `is_epic` and `color` say whether (and how) to show it as the issue's epic. */
  parent: { id: string; key: string; title: string; is_epic: number; color: string | null } | null;
  /** When the parent is not an epic: the nearest epic up the parent chain (e.g. a task under a sub-task of a story), else null. */
  inherited_epic: { id: string; key: string; title: string; color: string | null } | null;
  sub_issues: { total: number; done: number };
}

export function hydrate(rows: IssueRow[]): IssueDTO[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const assignees = all<{ issue_id: string; user_id: string }>(
    `SELECT issue_id, user_id FROM issue_assignees WHERE issue_id IN (${ph})`,
    ids,
  );
  const labels = all<{ issue_id: string; label_id: string }>(
    `SELECT issue_id, label_id FROM issue_labels WHERE issue_id IN (${ph})`,
    ids,
  );
  const mods = all<{ issue_id: string; module_id: string }>(
    `SELECT issue_id, module_id FROM issue_modules WHERE issue_id IN (${ph})`,
    ids,
  );
  const subs = all<{ parent_id: string; total: number; done: number }>(
    `SELECT i.parent_id, COUNT(*) AS total,
            SUM(CASE WHEN s.category IN ('completed','cancelled') THEN 1 ELSE 0 END) AS done
       FROM issues i JOIN states s ON s.id = i.state_id
      WHERE i.parent_id IN (${ph}) AND i.archived_at IS NULL GROUP BY i.parent_id`,
    ids,
  );
  const projectIds = [...new Set(rows.map((r) => r.project_id))];
  const pph = projectIds.map(() => '?').join(',');
  const projects = new Map(
    all<{ id: string; key: string }>(`SELECT id, key FROM projects WHERE id IN (${pph})`, projectIds).map((p) => [p.id, p.key]),
  );
  const states = new Map(all(`SELECT id, name, color, category FROM states WHERE project_id IN (${pph})`, projectIds).map((s) => [s.id, s]));
  const types = new Map(
    all(`SELECT id, name, icon, color, is_epic FROM issue_types WHERE project_id IN (${pph})`, projectIds).map((t) => [t.id, t]),
  );
  const parentIds = [...new Set(rows.map((r) => r.parent_id).filter(Boolean))] as string[];
  const parents = new Map(
    parentIds.length
      ? all<{ id: string; title: string; key: string; is_epic: number | null; color: string | null }>(
          `SELECT i.id, i.title, p.key || '-' || i.number AS key, t.is_epic, i.color FROM issues i JOIN projects p ON p.id = i.project_id
            LEFT JOIN issue_types t ON t.id = i.type_id
            WHERE i.id IN (${parentIds.map(() => '?').join(',')})`,
          parentIds,
        ).map((p) => [p.id, { id: p.id, key: p.key, title: p.title, is_epic: p.is_epic ?? 0, color: p.color }])
      : [],
  );
  // Parents that are not epics: walk up their chain (at most 10 levels, so a cycle cannot loop) to the nearest epic.
  const plainParents = parentIds.filter((id) => !parents.get(id)?.is_epic);
  const inherited = new Map(
    plainParents.length
      ? all<{ start: string; id: string; title: string; key: string; color: string | null }>(
          `WITH RECURSIVE up(start, id, depth) AS (
             SELECT i.id, i.parent_id, 1 FROM issues i WHERE i.id IN (${plainParents.map(() => '?').join(',')}) AND i.parent_id IS NOT NULL
             UNION ALL
             SELECT up.start, i.parent_id, up.depth + 1 FROM up JOIN issues i ON i.id = up.id LEFT JOIN issue_types t ON t.id = i.type_id
              WHERE COALESCE(t.is_epic, 0) = 0 AND i.parent_id IS NOT NULL AND up.depth < 10
           )
           SELECT up.start, i.id, i.title, p.key || '-' || i.number AS key, i.color
             FROM up JOIN issues i ON i.id = up.id JOIN projects p ON p.id = i.project_id JOIN issue_types t ON t.id = i.type_id
            WHERE t.is_epic = 1 ORDER BY up.depth DESC`,
          plainParents,
        ).map((e) => [e.start, { id: e.id, key: e.key, title: e.title, color: e.color }])
      : [],
  );
  const group = <T extends { issue_id: string }>(list: T[], pick: (t: T) => string) => {
    const m = new Map<string, string[]>();
    for (const x of list) m.set(x.issue_id, [...(m.get(x.issue_id) ?? []), pick(x)]);
    return m;
  };
  const aMap = group(assignees, (a) => a.user_id);
  const lMap = group(labels, (l) => l.label_id);
  const mMap = group(mods, (m) => m.module_id);
  const sMap = new Map(subs.map((s) => [s.parent_id, { total: s.total, done: s.done }]));
  return rows.map((r) => {
    const pkey = projects.get(r.project_id)!;
    return {
      ...r,
      key: `${pkey}-${r.number}`,
      project_key: pkey,
      state: states.get(r.state_id),
      type: r.type_id ? (types.get(r.type_id) ?? null) : null,
      assignee_ids: aMap.get(r.id) ?? [],
      label_ids: lMap.get(r.id) ?? [],
      module_ids: mMap.get(r.id) ?? [],
      parent: r.parent_id ? (parents.get(r.parent_id) ?? null) : null,
      inherited_epic: r.parent_id ? (inherited.get(r.parent_id) ?? null) : null,
      sub_issues: sMap.get(r.id) ?? { total: 0, done: 0 },
    };
  });
}

export function getIssue(idOrKey: string): IssueRow | undefined {
  const m = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(idOrKey);
  if (m) {
    return get<IssueRow>(
      'SELECT i.* FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.key = ? COLLATE NOCASE AND i.number = ?',
      [m[1], Number(m[2])],
    );
  }
  return get<IssueRow>('SELECT * FROM issues WHERE id = ?', [idOrKey]);
}

export function requireIssue(idOrKey: string): IssueRow {
  const i = getIssue(idOrKey);
  if (!i) throw new HttpError(404, 'Issue not found');
  return i;
}

export const issueKey = (issue: IssueRow) => `${get<{ key: string }>('SELECT key FROM projects WHERE id = ?', [issue.project_id])!.key}-${issue.number}`;

export interface IssueFilter {
  projectIds: string[];
  stateIds?: string[];
  stateCategories?: string[];
  assigneeIds?: string[];
  unassigned?: boolean;
  labelIds?: string[];
  typeIds?: string[];
  priorities?: string[];
  cycleId?: string | 'none' | 'active';
  /** children of any of these epic issues; 'none' = issues whose parent is not an epic */
  epicIds?: string[];
  /** state names, matched case-insensitively (works across projects) */
  stateNames?: string[];
  /** label names, matched case-insensitively (works across projects) */
  labelNames?: string[];
  /** story-point values; 'none' = not estimated */
  estimates?: string[];
  /** completed_at window (ISO, from inclusive / to exclusive); closedNone = only open issues */
  closedFrom?: string;
  closedTo?: string;
  closedNone?: boolean;
  /** updated_at window (ISO, from inclusive / to exclusive) */
  updatedFrom?: string;
  updatedTo?: string;
  reporterId?: string;
  watcherId?: string;
  parentId?: string | 'none';
  /** default: only accepted (non-intake) issues; 'pending' etc. for the triage queue; 'all' for everything */
  intake?: string;
  /** default false: archived issues are hidden; true: only archived; 'all': both */
  archived?: boolean | 'all';
  /** issues overlapping a date window (calendar / timeline) */
  from?: string;
  to?: string;
  q?: string;
  updatedSince?: string;
  orderBy?: 'position' | 'updated' | 'created' | 'completed' | 'priority';
  limit?: number;
  offset?: number;
}

export function listIssues(f: IssueFilter): IssueRow[] {
  if (!f.projectIds.length) return [];
  const where: string[] = [];
  const p: any[] = [];
  const inList = (col: string, vals: any[]) => {
    where.push(`${col} IN (${vals.map(() => '?').join(',')})`);
    p.push(...vals);
  };
  inList('i.project_id', f.projectIds);
  if (f.stateIds?.length) inList('i.state_id', f.stateIds);
  if (f.stateCategories?.length) inList('s.category', f.stateCategories);
  if (f.typeIds?.length) inList('i.type_id', f.typeIds);
  if (f.priorities?.length) inList('i.priority', f.priorities);
  if (f.assigneeIds?.length || f.unassigned) {
    const parts: string[] = [];
    if (f.assigneeIds?.length) {
      parts.push(`i.id IN (SELECT issue_id FROM issue_assignees WHERE user_id IN (${f.assigneeIds.map(() => '?').join(',')}))`);
      p.push(...f.assigneeIds);
    }
    if (f.unassigned) parts.push('i.id NOT IN (SELECT issue_id FROM issue_assignees)');
    where.push(`(${parts.join(' OR ')})`);
  }
  if (f.labelIds?.length) {
    where.push(`i.id IN (SELECT issue_id FROM issue_labels WHERE label_id IN (${f.labelIds.map(() => '?').join(',')}))`);
    p.push(...f.labelIds);
  }
  if (f.cycleId === 'none') where.push('i.cycle_id IS NULL');
  else if (f.cycleId === 'active') where.push(`i.cycle_id IN (SELECT id FROM cycles WHERE status = 'active')`);
  else if (f.cycleId) {
    where.push('i.cycle_id = ?');
    p.push(f.cycleId);
  }
  if (f.reporterId) {
    where.push('i.reporter_id = ?');
    p.push(f.reporterId);
  }
  if (f.watcherId) {
    where.push('i.id IN (SELECT issue_id FROM issue_watchers WHERE user_id = ?)');
    p.push(f.watcherId);
  }
  if (f.epicIds?.length) {
    const ids = f.epicIds.filter((m) => m !== 'none');
    const parts: string[] = [];
    if (ids.length) {
      parts.push(`i.parent_id IN (${ids.map(() => '?').join(',')})`);
      p.push(...ids);
    }
    if (f.epicIds.includes('none'))
      parts.push('NOT EXISTS (SELECT 1 FROM issues pe JOIN issue_types pt ON pt.id = pe.type_id WHERE pe.id = i.parent_id AND pt.is_epic = 1)');
    where.push(`(${parts.join(' OR ')})`);
  }
  if (f.stateNames?.length) {
    where.push(`LOWER(s.name) IN (${f.stateNames.map(() => '?').join(',')})`);
    p.push(...f.stateNames.map((n) => n.toLowerCase()));
  }
  if (f.labelNames?.length) {
    where.push(`i.id IN (SELECT il.issue_id FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE LOWER(l.name) IN (${f.labelNames.map(() => '?').join(',')}))`);
    p.push(...f.labelNames.map((n) => n.toLowerCase()));
  }
  if (f.estimates?.length) {
    const vals = f.estimates.filter((e) => e !== 'none').map(Number).filter((n) => Number.isFinite(n));
    const parts: string[] = [];
    if (vals.length) {
      parts.push(`i.estimate IN (${vals.map(() => '?').join(',')})`);
      p.push(...vals);
    }
    if (f.estimates.includes('none')) parts.push('i.estimate IS NULL');
    if (parts.length) where.push(`(${parts.join(' OR ')})`);
  }
  if (f.closedNone) where.push('i.completed_at IS NULL');
  if (f.closedFrom) {
    where.push('i.completed_at >= ?');
    p.push(f.closedFrom);
  }
  if (f.closedTo) {
    where.push('i.completed_at < ?');
    p.push(f.closedTo);
  }
  if (f.updatedFrom) {
    where.push('i.updated_at >= ?');
    p.push(f.updatedFrom);
  }
  if (f.updatedTo) {
    where.push('i.updated_at < ?');
    p.push(f.updatedTo);
  }
  if (f.intake === 'all') {
    // no intake filter
  } else if (f.intake) {
    inList('i.intake_status', f.intake.split(','));
  } else {
    where.push(`(i.intake_status IS NULL OR i.intake_status = 'accepted')`);
  }
  if (f.archived !== 'all') where.push(f.archived ? 'i.archived_at IS NOT NULL' : 'i.archived_at IS NULL');
  if (f.from) {
    where.push('COALESCE(i.due_date, i.start_date) >= ?');
    p.push(f.from);
  }
  if (f.to) {
    where.push('COALESCE(i.start_date, i.due_date) <= ?');
    p.push(f.to);
  }
  if (f.parentId === 'none') where.push('i.parent_id IS NULL');
  else if (f.parentId) {
    where.push('i.parent_id = ?');
    p.push(f.parentId);
  }
  if (f.updatedSince) {
    where.push('i.updated_at >= ?');
    p.push(f.updatedSince);
  }
  if (f.q?.trim()) {
    const q = f.q.trim();
    const km = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(q);
    if (km) {
      where.push('(pr.key = ? COLLATE NOCASE AND i.number = ?)');
      p.push(km[1], Number(km[2]));
    } else if (/^\d+$/.test(q)) {
      where.push('(i.number = ? OR i.title LIKE ?)');
      p.push(Number(q), `%${q}%`);
    } else {
      where.push('(i.title LIKE ? OR i.description LIKE ?)');
      p.push(`%${q}%`, `%${q}%`);
    }
  }
  const order = {
    position: 'i.position ASC, i.number DESC',
    updated: 'i.updated_at DESC',
    created: 'i.created_at DESC',
    // id breaks ties (bulk transitions, imports share one timestamp) so offset paging neither repeats nor skips rows.
    completed: 'i.completed_at IS NULL, i.completed_at DESC, i.id',
    priority: `CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, i.position`,
  }[f.orderBy ?? 'position'];
  const sql = `SELECT i.* FROM issues i JOIN states s ON s.id = i.state_id JOIN projects pr ON pr.id = i.project_id
    WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`;
  p.push(Math.min(f.limit ?? 2000, 5000), f.offset ?? 0);
  return all<IssueRow>(sql, p);
}

export interface IssueInput {
  title?: string;
  description?: string;
  type_id?: string | null;
  state_id?: string;
  priority?: Priority;
  estimate?: number | null;
  parent_id?: string | null;
  cycle_id?: string | null;
  start_date?: string | null;
  due_date?: string | null;
  position?: number;
  assignee_ids?: string[];
  label_ids?: string[];
  module_ids?: string[];
  intake_status?: IssueRow['intake_status'];
  intake_source?: string | null;
  reporter_id?: string | null;
  external_key?: string | null;
  created_at?: string;
  color?: string | null;
}

function validateRefs(projectId: string, input: IssueInput) {
  const check = (table: string, refId: string | null | undefined, what: string) => {
    if (refId && !get(`SELECT 1 FROM ${table} WHERE id = ? AND project_id = ?`, [refId, projectId]))
      throw new HttpError(400, `Unknown ${what}`);
  };
  check('states', input.state_id, 'state');
  check('issue_types', input.type_id, 'issue type');
  check('cycles', input.cycle_id, 'cycle');
  if (input.parent_id && !get('SELECT 1 FROM issues WHERE id = ?', [input.parent_id])) throw new HttpError(400, 'Unknown parent');
  for (const l of input.label_ids ?? []) check('labels', l, 'label');
  for (const m of input.module_ids ?? []) check('modules', m, 'module');
  for (const u of input.assignee_ids ?? [])
    if (!get('SELECT 1 FROM users WHERE id = ?', [u])) throw new HttpError(400, 'Unknown assignee');
}

const stateCategory = (stateId: string) => get<{ category: string }>('SELECT category FROM states WHERE id = ?', [stateId])?.category ?? '';
const isClosedState = (stateId: string) => ['completed', 'cancelled'].includes(stateCategory(stateId));

export function createIssue(actor: User | null, projectId: string, input: IssueInput & { title: string }, opts: { silent?: boolean } = {}) {
  const target = requireProject(projectId);
  if (target.source_project_ids) throw new HttpError(400, `${target.name} is an aggregated board; create the issue in one of its projects`);
  validateRefs(projectId, input);
  const issue = tx(() => {
    run('UPDATE projects SET issue_seq = issue_seq + 1 WHERE id = ?', [projectId]);
    const { issue_seq } = get<{ issue_seq: number }>('SELECT issue_seq FROM projects WHERE id = ?', [projectId])!;
    const stateId =
      input.state_id ??
      get<{ id: string }>(
        `SELECT id FROM states WHERE project_id = ? ORDER BY CASE category WHEN 'backlog' THEN 0 WHEN 'unstarted' THEN 1 ELSE 2 END, position LIMIT 1`,
        [projectId],
      )!.id;
    const typeId =
      input.type_id === undefined
        ? (get<{ id: string }>('SELECT id FROM issue_types WHERE project_id = ? AND is_epic = 0 AND is_subtask = 0 ORDER BY position LIMIT 1', [projectId])?.id ?? null)
        : input.type_id;
    const minPos = get<{ p: number | null }>('SELECT MIN(position) AS p FROM issues WHERE project_id = ? AND state_id = ?', [projectId, stateId])?.p;
    const ts = input.created_at ?? now();
    const row: IssueRow = {
      id: id(),
      project_id: projectId,
      number: issue_seq,
      title: input.title.trim(),
      description: input.description ?? '',
      type_id: typeId,
      state_id: stateId,
      priority: input.priority ?? 'none',
      estimate: input.estimate ?? null,
      reporter_id: input.reporter_id !== undefined ? input.reporter_id : (actor?.id ?? null),
      parent_id: input.parent_id ?? null,
      cycle_id: input.cycle_id ?? null,
      start_date: input.start_date ?? null,
      due_date: input.due_date ?? null,
      position: input.position ?? (minPos ?? 1000) - 1,
      external_key: input.external_key ?? null,
      intake_status: input.intake_status ?? null,
      intake_source: input.intake_source ?? null,
      snoozed_until: null,
      archived_at: null,
      created_at: ts,
      updated_at: ts,
      completed_at: isClosedState(stateId) ? ts : null,
      color: input.color ?? null,
    };
    insert('issues', row);
    for (const u of new Set(input.assignee_ids ?? [])) insert('issue_assignees', { issue_id: row.id, user_id: u });
    for (const l of new Set(input.label_ids ?? [])) insert('issue_labels', { issue_id: row.id, label_id: l });
    for (const m of new Set(input.module_ids ?? [])) insert('issue_modules', { issue_id: row.id, module_id: m });
    const watchers = new Set([actor?.id, row.reporter_id, ...(input.assignee_ids ?? [])].filter(Boolean) as string[]);
    for (const w of watchers) watch(row.id, w);
    if (!opts.silent) insert('activities', { id: id(), issue_id: row.id, actor_id: actor?.id ?? null, field: 'created', created_at: ts });
    return row;
  });
  if (!opts.silent) {
    const key = issueKey(issue);
    notify(
      (input.assignee_ids ?? []).filter((u) => u !== actor?.id),
      issue.id,
      actor,
      'assigned',
      `${actor?.name ?? 'Someone'} assigned you ${key}: ${issue.title}`,
      { action: `${actor?.name ?? 'Someone'} assigned this issue to you` },
    );
    bus.publish({ type: 'issue.created', projectId, issueId: issue.id, actorId: actor?.id ?? null });
  }
  return issue;
}

export function watch(issueId: string, userId: string) {
  run('INSERT OR IGNORE INTO issue_watchers (issue_id, user_id) VALUES (?, ?)', [issueId, userId]);
}

const SCALAR_FIELDS = ['title', 'description', 'type_id', 'state_id', 'priority', 'estimate', 'parent_id', 'cycle_id', 'start_date', 'due_date', 'position', 'intake_status', 'color'] as const;

export function updateIssue(actor: User | null, issue: IssueRow, input: IssueInput) {
  validateRefs(issue.project_id, input);
  if (input.parent_id && input.parent_id === issue.id) throw new HttpError(400, 'An issue cannot be its own parent');
  const changes: { field: string; old: string | null; new: string | null }[] = [];
  const patch: Record<string, any> = {};
  for (const f of SCALAR_FIELDS) {
    if (input[f] === undefined) continue;
    const next = f === 'title' && typeof input.title === 'string' ? input.title.trim() : input[f];
    if ((issue as any)[f] === next) continue;
    patch[f] = next;
    if (f !== 'position') changes.push({ field: f, old: str((issue as any)[f]), new: str(next) });
  }
  let addedAssignees: string[] = [];
  tx(() => {
    if (patch.state_id) {
      // completed_at is when the issue last entered its current category: moving between two Done states keeps it,
      // but Cancelled → Done (or back) starts a new date, so monthly reports put the issue where it was finished.
      const closed = isClosedState(patch.state_id);
      const sameCategory = stateCategory(patch.state_id) === stateCategory(issue.state_id);
      patch.completed_at = closed ? (sameCategory && issue.completed_at ? issue.completed_at : now()) : null;
    }
    if (Object.keys(patch).length) update('issues', issue.id, { ...patch, updated_at: now() });
    if (input.assignee_ids) {
      const cur = all<{ user_id: string }>('SELECT user_id FROM issue_assignees WHERE issue_id = ?', [issue.id]).map((r) => r.user_id);
      const next = [...new Set(input.assignee_ids)];
      addedAssignees = next.filter((u) => !cur.includes(u));
      const removed = cur.filter((u) => !next.includes(u));
      for (const u of removed) run('DELETE FROM issue_assignees WHERE issue_id = ? AND user_id = ?', [issue.id, u]);
      for (const u of addedAssignees) {
        insert('issue_assignees', { issue_id: issue.id, user_id: u });
        watch(issue.id, u);
      }
      if (addedAssignees.length || removed.length) changes.push({ field: 'assignees', old: cur.join(','), new: next.join(',') });
    }
    if (input.label_ids) {
      const cur = all<{ label_id: string }>('SELECT label_id FROM issue_labels WHERE issue_id = ?', [issue.id]).map((r) => r.label_id);
      const next = [...new Set(input.label_ids)];
      const added = next.filter((l) => !cur.includes(l));
      const removed = cur.filter((l) => !next.includes(l));
      for (const l of removed) run('DELETE FROM issue_labels WHERE issue_id = ? AND label_id = ?', [issue.id, l]);
      for (const l of added) insert('issue_labels', { issue_id: issue.id, label_id: l });
      if (added.length || removed.length) changes.push({ field: 'labels', old: cur.join(','), new: next.join(',') });
    }
    if (input.module_ids) {
      const cur = all<{ module_id: string }>('SELECT module_id FROM issue_modules WHERE issue_id = ?', [issue.id]).map((r) => r.module_id);
      const next = [...new Set(input.module_ids)];
      const added = next.filter((m) => !cur.includes(m));
      const removed = cur.filter((m) => !next.includes(m));
      for (const m of removed) run('DELETE FROM issue_modules WHERE issue_id = ? AND module_id = ?', [issue.id, m]);
      for (const m of added) insert('issue_modules', { issue_id: issue.id, module_id: m });
      if (added.length || removed.length) changes.push({ field: 'modules', old: cur.join(','), new: next.join(',') });
    }
    if (changes.length && !Object.keys(patch).length) run('UPDATE issues SET updated_at = ? WHERE id = ?', [now(), issue.id]);
    for (const c of changes) {
      if (c.field === 'description') {
        insert('activities', { id: id(), issue_id: issue.id, actor_id: actor?.id ?? null, field: c.field, created_at: now() });
      } else {
        insert('activities', { id: id(), issue_id: issue.id, actor_id: actor?.id ?? null, field: c.field, old_value: c.old, new_value: c.new, created_at: now() });
      }
    }
  });
  if (changes.length || patch.position !== undefined) {
    const key = issueKey(issue);
    const title = input.title ?? issue.title;
    if (addedAssignees.length)
      notify(addedAssignees.filter((u) => u !== actor?.id), issue.id, actor, 'assigned', `${actor?.name ?? 'Someone'} assigned you ${key}: ${title}`, {
        action: `${actor?.name ?? 'Someone'} assigned this issue to you`,
      });
    // Like Jira's "Issue updated" event: every watcher (reporter, assignees, commenters, explicit watchers) hears about
    // edits. A status change keeps its own kind; other edits in the same save ride along in that one message.
    const who = actor?.name ?? 'Someone';
    const otherChanges = changes.filter((c) => c.field !== 'state_id' && c.field !== 'intake_status');
    const others = describeChanges(otherChanges);
    const lines = changeLines(otherChanges);
    // "Description: edited" alone says nothing; the email also lists the lines that were removed and added.
    const desc = changes.find((c) => c.field === 'description');
    const diff = (desc && textDiff('Description changes', desc.old ?? '', desc.new ?? '')) || undefined;
    const stateChange = changes.find((c) => c.field === 'state_id');
    if (stateChange) {
      const stateName = (sid: string | null) => get<{ name: string }>('SELECT name FROM states WHERE id = ?', [sid])?.name ?? '?';
      const st = { name: stateName(stateChange.new) };
      const extra = others.length ? `\nAlso changed: ${others.join('; ')}` : '';
      notifyWatchers(issue.id, actor, 'state', `${who} moved ${key} to ${st.name}${extra}`, addedAssignees, {
        action: `${who} changed the status`,
        lines: [{ label: 'Status', from: stateName(stateChange.old), value: st.name }, ...lines],
        diff,
      });
    } else if (others.length) {
      // Newly added assignees already got an "assigned" notification for this save.
      notifyWatchers(issue.id, actor, 'updated', `${who} updated ${key}:\n${others.map((o) => `• ${o}`).join('\n')}`, addedAssignees, {
        action: `${who} updated this issue`,
        lines,
        diff,
      });
    }
    bus.publish({ type: 'issue.updated', projectId: issue.project_id, issueId: issue.id, actorId: actor?.id ?? null, changes });
  }
  return get<IssueRow>('SELECT * FROM issues WHERE id = ?', [issue.id])!;
}

/**
 * Put the given issues of one project into exactly this order, without disturbing anything else: the listed issues
 * trade the manual-order slots (positions) they already hold among themselves, so issues that are not listed keep
 * their place relative to the block. Tied positions are spread first, otherwise the tie-break (newest first) would
 * decide the order instead of the caller. Returns how many issues actually moved.
 *
 * Ordering is not an edit: no activity, no watcher notification and no updated_at bump, like a board drag.
 */
export function reorderIssues(actor: User | null, projectId: string, orderedIds: string[]): number {
  if (new Set(orderedIds).size !== orderedIds.length) throw new HttpError(400, 'An issue is listed more than once');
  if (orderedIds.length < 2) return 0;
  const moved: string[] = [];
  tx(() => {
    const rows = new Map<string, number>();
    // Chunked so a whole backlog stays below SQLite's bound-parameter limit.
    for (let i = 0; i < orderedIds.length; i += 500) {
      const chunk = orderedIds.slice(i, i + 500);
      for (const r of all<{ id: string; position: number }>(`SELECT id, position FROM issues WHERE project_id = ? AND id IN (${chunk.map(() => '?').join(',')})`, [projectId, ...chunk]))
        rows.set(r.id, r.position);
    }
    if (rows.size !== orderedIds.length) throw new HttpError(400, 'All issues must belong to the same project');
    const slots = [...rows.values()].sort((a, b) => a - b);
    for (let i = 0; i < slots.length; ) {
      let j = i + 1;
      while (j < slots.length && slots[j] === slots[i]) j++;
      const step = ((j < slots.length ? slots[j] : slots[i] + (j - i)) - slots[i]) / (j - i);
      for (let k = 1; k < j - i; k++) slots[i + k] = slots[i] + k * step;
      i = j;
    }
    orderedIds.forEach((iid, n) => {
      if (rows.get(iid) === slots[n]) return;
      run('UPDATE issues SET position = ? WHERE id = ?', [slots[n], iid]);
      moved.push(iid);
    });
  });
  for (const iid of moved) bus.publish({ type: 'issue.updated', projectId, issueId: iid, actorId: actor?.id ?? null, changes: [] });
  return moved.length;
}

/** Move one issue directly before or after another issue of the same project in the manual order. */
export function placeIssue(actor: User | null, issue: IssueRow, anchor: IssueRow, where: 'before' | 'after'): number {
  if (anchor.project_id !== issue.project_id) throw new HttpError(400, 'Both issues must be in the same project');
  if (anchor.id === issue.id) throw new HttpError(400, 'An issue cannot be placed relative to itself');
  // The whole project in display order; slotting the issue in next to its anchor there is right for every view
  // (backlog, a sprint, a board column), since they all sort by the same position.
  const order = all<{ id: string }>('SELECT id FROM issues WHERE project_id = ? ORDER BY position ASC, number DESC', [issue.project_id])
    .map((r) => r.id)
    .filter((x) => x !== issue.id);
  order.splice(order.indexOf(anchor.id) + (where === 'after' ? 1 : 0), 0, issue.id);
  return reorderIssues(actor, issue.project_id, order);
}

const str = (v: any) => (v === null || v === undefined ? null : String(v));

const FIELD_LABEL: Record<string, string> = {
  title: 'Title',
  description: 'Description',
  type_id: 'Type',
  priority: 'Priority',
  estimate: 'Estimate',
  parent_id: 'Parent',
  cycle_id: 'Sprint',
  start_date: 'Start date',
  due_date: 'Due date',
  assignees: 'Assignees',
  labels: 'Labels',
  modules: 'Modules',
};

function nameList(table: 'users' | 'labels' | 'modules', csv: string | null): string {
  const ids = (csv ?? '').split(',').filter(Boolean);
  if (!ids.length) return 'none';
  const rows = all<{ id: string; name: string }>(`SELECT id, name FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  return ids.map((i) => rows.find((r) => r.id === i)?.name ?? '?').join(', ');
}

function displayValue(field: string, v: string | null): string {
  if (v === null || v === '') return 'none';
  switch (field) {
    case 'type_id':
      return get<{ name: string }>('SELECT name FROM issue_types WHERE id = ?', [v])?.name ?? '?';
    case 'cycle_id':
      return get<{ name: string }>('SELECT name FROM cycles WHERE id = ?', [v])?.name ?? '?';
    case 'parent_id':
      return get<{ key: string }>(`SELECT p.key || '-' || i.number AS key FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?`, [v])?.key ?? '?';
    case 'assignees':
      return nameList('users', v);
    case 'labels':
      return nameList('labels', v);
    case 'modules':
      return nameList('modules', v);
    default:
      return v.length > 80 ? `${v.slice(0, 80)}…` : v;
  }
}

/** The UI calls an issue's parent its "Epic" when that parent is one; messages follow. */
const isEpicIssue = (issueId: string | null) => !!issueId && !!get('SELECT 1 FROM issues i JOIN issue_types t ON t.id = i.type_id WHERE i.id = ? AND t.is_epic = 1', [issueId]);

/** One `{ label, from, value }` per notifiable change, with ids resolved to names. The email shows each on its own line. */
export function changeLines(changes: { field: string; old: string | null; new: string | null }[]): NonNullable<EmailDetail['lines']> {
  return changes
    .filter((c) => FIELD_LABEL[c.field])
    .map((c) =>
      c.field === 'description'
        ? { label: FIELD_LABEL[c.field], value: 'edited' }
        : { label: c.field === 'parent_id' && isEpicIssue(c.new ?? c.old) ? 'Epic' : FIELD_LABEL[c.field], from: displayValue(c.field, c.old), value: displayValue(c.field, c.new) },
    );
}

/** Human-readable "Priority: high → urgent" lines for notification messages. */
export function describeChanges(changes: { field: string; old: string | null; new: string | null }[]): string[] {
  return changeLines(changes).map((l) => (l.from === undefined ? `${l.label} ${l.value}` : `${l.label}: ${l.from} → ${l.value}`));
}

export function deleteIssue(actor: User, issue: IssueRow) {
  run('DELETE FROM issues WHERE id = ?', [issue.id]);
  bus.publish({ type: 'issue.deleted', projectId: issue.project_id, issueId: issue.id, actorId: actor.id });
}

/**
 * Move an issue to another project: it is re-created there under a new key and the old one is deleted. State, type
 * and labels are matched by name (state falls back to the same category, type to the same kind); the sprint and
 * modules belong to the old project and are dropped. Everything hanging off the issue comes along: comments,
 * activity, attachments, worklogs, watchers, links, Claude runs, dev links and inbox entries. Its parent (an epic can
 * live in any project) is kept, and its children now point at the new issue.
 */
function moveOne(actor: User, issue: IssueRow, target: ProjectRow): { created: IssueRow; oldKey: string } {
  const state = get<{ name: string; category: string }>('SELECT name, category FROM states WHERE id = ?', [issue.state_id])!;
  const type = issue.type_id ? get<{ name: string; is_epic: number; is_subtask: number }>('SELECT name, is_epic, is_subtask FROM issue_types WHERE id = ?', [issue.type_id]) : undefined;
  const typeId = type
    ? (get<{ id: string }>('SELECT id FROM issue_types WHERE project_id = ? AND name = ? COLLATE NOCASE LIMIT 1', [target.id, type.name])?.id ??
      get<{ id: string }>('SELECT id FROM issue_types WHERE project_id = ? AND is_epic = ? AND is_subtask = ? ORDER BY position LIMIT 1', [target.id, type.is_epic, type.is_subtask])?.id)
    : undefined;
  // Falling back to the default type would quietly turn an epic into a plain issue (and drop it from its issues).
  if (type?.is_epic && !typeId) throw new HttpError(400, `${target.name} has no epic type, so ${issueKey(issue)} cannot move there as an epic`);
  const labels = all<{ name: string }>('SELECT l.name FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE il.issue_id = ?', [issue.id]).map((l) => l.name);
  const oldKey = issueKey(issue);
  const created = tx(() => {
    const created = createIssue(
      actor,
      target.id,
      {
        title: issue.title,
        description: issue.description,
        priority: issue.priority,
        estimate: issue.estimate,
        start_date: issue.start_date,
        due_date: issue.due_date,
        parent_id: issue.parent_id,
        color: issue.color,
        state_id:
          get<{ id: string }>('SELECT id FROM states WHERE project_id = ? AND name = ? COLLATE NOCASE LIMIT 1', [target.id, state.name])?.id ??
          get<{ id: string }>('SELECT id FROM states WHERE project_id = ? AND category = ? ORDER BY position LIMIT 1', [target.id, state.category])?.id,
        // No type stays no type; a type without a match in the target becomes the target's default type.
        type_id: type ? (typeId ?? undefined) : null,
        assignee_ids: all<{ user_id: string }>('SELECT user_id FROM issue_assignees WHERE issue_id = ?', [issue.id]).map((a) => a.user_id),
        label_ids: labels.map((n) => get<{ id: string }>('SELECT id FROM labels WHERE project_id = ? AND name = ? COLLATE NOCASE', [target.id, n])?.id).filter(Boolean) as string[],
        reporter_id: issue.reporter_id,
        created_at: issue.created_at,
      },
      { silent: true },
    );
    const [from, to] = [issue.id, created.id];
    for (const table of ['comments', 'activities', 'attachments', 'worklogs', 'notifications', 'claude_runs']) run(`UPDATE ${table} SET issue_id = ? WHERE issue_id = ?`, [to, from]);
    // Tables with a uniqueness the new issue may already satisfy (createIssue adds watchers): keep the existing row.
    run('UPDATE OR IGNORE issue_watchers SET issue_id = ? WHERE issue_id = ?', [to, from]);
    run('UPDATE OR IGNORE dev_links SET issue_id = ? WHERE issue_id = ?', [to, from]);
    run('UPDATE OR IGNORE issue_links SET source_id = ? WHERE source_id = ?', [to, from]);
    run('UPDATE OR IGNORE issue_links SET target_id = ? WHERE target_id = ?', [to, from]);
    run('UPDATE issues SET parent_id = ? WHERE parent_id = ?', [to, from]);
    run('UPDATE issues SET archived_at = ?, completed_at = ?, updated_at = ? WHERE id = ?', [issue.archived_at, issue.completed_at ?? created.completed_at, now(), to]);
    insert('activities', { id: id(), issue_id: to, actor_id: actor.id, field: 'project', old_value: oldKey, new_value: `${target.key}-${created.number}`, created_at: now() });
    run('DELETE FROM issues WHERE id = ?', [from]);
    return get<IssueRow>('SELECT * FROM issues WHERE id = ?', [to])!;
  });
  return { created, oldKey };
}

/**
 * Move issues to another project, all or none: every move runs in one transaction, so a failure (say, an epic and a
 * project without an epic type) leaves every issue where it was. Issues already in the target are left alone.
 * Comments, notifications and live events follow once everything is committed. Returns the issues as they are after
 * all the moves, in the given order (a child moved before its epic points at the epic's new row).
 */
export function moveIssues(actor: User, issues: IssueRow[], target: ProjectRow): IssueRow[] {
  if (target.source_project_ids) throw new HttpError(400, `${target.name} is an aggregated board; move issues to one of its projects`);
  type Move = { id: string; from?: IssueRow; oldKey?: string };
  const moves = tx(() =>
    issues.map((i): Move => {
      // Re-read: an earlier move in this batch may have re-pointed this issue's parent.
      const cur = requireIssue(i.id);
      if (cur.project_id === target.id) return { id: cur.id };
      const { created, oldKey } = moveOne(actor, cur, target);
      return { id: created.id, from: cur, oldKey };
    }),
  );
  const ids = moves.map((m) => m.id);
  for (const m of moves) {
    if (!m.from) continue;
    addComment(actor, get<IssueRow>('SELECT * FROM issues WHERE id = ?', [m.id])!, `Moved from ${m.oldKey}`, 'system');
    bus.publish({ type: 'issue.deleted', projectId: m.from.project_id, issueId: m.from.id, actorId: actor.id });
    bus.publish({ type: 'issue.created', projectId: target.id, issueId: m.id, actorId: actor.id });
  }
  return ids.map((x) => get<IssueRow>('SELECT * FROM issues WHERE id = ?', [x])!);
}

export function addComment(actor: User | null, issue: IssueRow, body: string, source = 'web') {
  if (!body.trim()) throw new HttpError(400, 'Comment is empty');
  const c = insert('comments', { id: id(), issue_id: issue.id, author_id: actor?.id ?? null, body, source, created_at: now(), updated_at: now() });
  run('UPDATE issues SET updated_at = ? WHERE id = ?', [now(), issue.id]);
  if (actor && !actor.is_bot) watch(issue.id, actor.id);
  const key = issueKey(issue);
  // The email carries more of the comment than the one-line inbox entry does.
  const quote = body.length > 600 ? `${body.slice(0, 600)}…` : body;
  const mentioned = notifyMentions(actor, issue, body);
  notifyWatchers(issue.id, actor, 'comment', `${actor?.name ?? 'Someone'} commented on ${key}: ${body.slice(0, 120)}`, mentioned, { action: `${actor?.name ?? 'Someone'} commented`, quote });
  bus.publish({ type: 'comment.created', projectId: issue.project_id, issueId: issue.id, commentId: c.id, actorId: actor?.id ?? null });
  return c;
}

/** Tell everyone @mentioned in `body` (except the author and anyone in `already`) and make them watchers. */
export function notifyMentions(actor: User | null, issue: IssueRow, body: string, already: string[] = []): string[] {
  const mentioned = mentionedUserIds(body).filter((u) => u !== actor?.id && !already.includes(u));
  for (const u of mentioned) watch(issue.id, u);
  const who = actor?.name ?? 'Someone';
  notify(mentioned, issue.id, actor, 'mention', `${who} mentioned you on ${issueKey(issue)}`, { action: `${who} mentioned you in a comment`, quote: body.length > 600 ? `${body.slice(0, 600)}…` : body });
  return mentioned;
}

/** `@handle` where handle is the email local part, e.g. `@jane.doe`. */
export function mentionedUserIds(body: string): string[] {
  const handles = [...body.matchAll(/(^|\s)@([a-zA-Z0-9._-]+)/g)].map((m) => m[2].toLowerCase().replace(/[.]+$/, ''));
  if (!handles.length) return [];
  return all<{ id: string; email: string }>('SELECT id, email FROM users WHERE active = 1 AND is_bot = 0')
    .filter((u) => handles.includes(u.email.split('@')[0].toLowerCase()))
    .map((u) => u.id);
}

export function notify(userIds: string[], issueId: string | null, actor: User | null, kind: string, message: string, email?: EmailDetail) {
  for (const u of new Set(userIds)) {
    insert('notifications', { id: id(), user_id: u, issue_id: issueId, actor_id: actor?.id ?? null, kind, message, created_at: now() });
    bus.publish({ type: 'notification', userId: u });
    emailNotification(u, issueId, kind, message, email);
  }
}

function notifyWatchers(issueId: string, actor: User | null, kind: string, message: string, exclude: string[] = [], email?: EmailDetail) {
  const watchers = all<{ user_id: string }>('SELECT user_id FROM issue_watchers WHERE issue_id = ?', [issueId])
    .map((w) => w.user_id)
    .filter((u) => u !== actor?.id && !exclude.includes(u));
  notify(watchers, issueId, actor, kind, message, email);
}
