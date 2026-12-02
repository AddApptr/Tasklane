// Tasklane MCP tools, shared by the stdio server (mcp/server.ts) and the remote
// Streamable HTTP endpoint (server/routes/mcp.ts). Tools talk to Tasklane's REST API
// through an injected `api` function, so every call runs with the caller's permissions.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export class ApiError extends Error {}

export type ApiFn = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;

/** Turn a raw HTTP response into parsed JSON, or throw an ApiError with the server's message. */
export function parseApiResponse(method: string, path: string, status: number, text: string): any {
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON response
  }
  if (status < 200 || status >= 300) throw new ApiError(`${method} ${path} → ${status}: ${json?.error ?? json?.message ?? text.slice(0, 300)}`);
  return json;
}

/** ApiFn over HTTP with a bearer token (used by the stdio server). */
export function httpApi(base: string, token: string): ApiFn {
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return parseApiResponse(method, path, res.status, await res.text());
  };
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A YYYY-MM-DD date as the ISO timestamp of its UTC midnight; `next` gives the following midnight (for inclusive end dates). */
export function dayStart(date: string, next = false): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new Error(`Invalid date "${date}" (use YYYY-MM-DD)`);
  return new Date(Date.parse(`${date}T00:00:00Z`) + (next ? DAY_MS : 0)).toISOString();
}

/**
 * A month reference as a [from, to) window in UTC: '2026-11', 'november', 'nov 2026', 'November 2026',
 * 'this month' or 'last month'. A month name without a year is the latest such month that has started.
 */
export function monthRange(ref: string, today = new Date()): { from: string; to: string; label: string } {
  const r = ref.trim().toLowerCase();
  let y = today.getUTCFullYear();
  let m: number;
  const iso = /^(\d{4})-(\d{1,2})$/.exec(r);
  if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]) - 1;
    if (m < 0 || m > 11) throw new Error(`Unknown month "${ref}"`);
  } else if (r === 'this month' || r === 'current month') {
    m = today.getUTCMonth();
  } else if (r === 'last month' || r === 'previous month') {
    m = today.getUTCMonth() - 1;
  } else {
    const named = /^([a-z]+)\.?(?:[\s,]+(\d{4}))?$/.exec(r);
    const idx = named && named[1].length >= 3 ? MONTHS.findIndex((n) => n.startsWith(named[1])) : -1;
    if (!named || idx < 0) throw new Error(`Unknown month "${ref}". Use YYYY-MM, a month name (optionally with a year), 'this month' or 'last month'`);
    m = idx;
    if (named[2]) y = Number(named[2]);
    else if (m > today.getUTCMonth()) y -= 1;
  }
  // Date.UTC rolls month -1 (last month, in January) over into December of the year before.
  const from = Date.UTC(y, m, 1);
  const to = Date.UTC(y, m + 1, 1);
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), label: new Date(from).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
}

type ToolResult = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type ToolOutput = string | { text: string; data?: unknown; isError?: boolean };

/** Wrap a tool body so API errors become isError results instead of protocol errors. */
function handler<A>(fn: (args: A) => Promise<ToolOutput>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      const out = await fn(args);
      if (typeof out === 'string') return { content: [{ type: 'text', text: out }] };
      return {
        content: [{ type: 'text', text: out.text }],
        ...(out.data !== undefined ? { structuredContent: { result: out.data } } : {}),
        ...(out.isError ? { isError: true } : {}),
      };
    } catch (e: any) {
      return { content: [{ type: 'text', text: e instanceof ApiError ? e.message : `Error: ${e?.message ?? e}` }], isError: true };
    }
  };
}

export interface ToolOptions {
  /** Tool names to leave out (the public connector drops run_claude). */
  exclude?: string[];
}

/** Register the Tasklane tools on `server`. `BASE` is the web URL used in issue links. */
export function registerTasklaneTools(server: McpServer, api: ApiFn, BASE: string, opts: ToolOptions = {}) {
  const tool = ((name: string, ...rest: any[]) => (opts.exclude?.includes(name) ? undefined : (server.registerTool as any)(name, ...rest))) as typeof server.registerTool;

  // ---------- lookups (cached per server instance) ----------

  let usersCache: any[] | null = null;
  async function users(): Promise<any[]> {
    if (!usersCache) usersCache = await api('GET', '/api/users');
    return usersCache!;
  }
  let meCache: any = null;
  async function me() {
    if (!meCache) meCache = await api('GET', '/api/me');
    return meCache;
  }
  const userName = (list: any[], uid: string) => list.find((u) => u.id === uid)?.name ?? uid;

  async function project(keyOrId: string): Promise<any> {
    return api('GET', `/api/projects/${encodeURIComponent(keyOrId)}`);
  }

  const norm = (s: string) => s.trim().toLowerCase();

  async function resolveUser(ref: string): Promise<string> {
    if (ref === 'me') return (await me()).id;
    const list = await users();
    const u = list.find((x) => x.id === ref || norm(x.email) === norm(ref) || norm(x.name) === norm(ref) || norm(x.email.split('@')[0]) === norm(ref));
    if (!u) throw new Error(`Unknown user "${ref}" (use an email, name, user id or 'me')`);
    return u.id;
  }

  function resolveState(p: any, ref: string): string {
    const r = norm(ref);
    const byName = p.states.find((s: any) => s.id === ref || norm(s.name) === r);
    if (byName) return byName.id;
    const alias: Record<string, string> = {
      done: 'completed', completed: 'completed', closed: 'completed', resolved: 'completed',
      'in progress': 'started', started: 'started', doing: 'started',
      todo: 'unstarted', 'to do': 'unstarted', unstarted: 'unstarted',
      backlog: 'backlog', cancelled: 'cancelled', canceled: 'cancelled',
    };
    const cat = alias[r];
    const byCat = cat && p.states.filter((s: any) => s.category === cat).sort((a: any, b: any) => a.position - b.position)[0];
    if (byCat) return byCat.id;
    throw new Error(`Unknown state "${ref}". Available: ${p.states.map((s: any) => s.name).join(', ')}`);
  }

  function resolveType(p: any, ref: string): string {
    const t = p.types.find((x: any) => x.id === ref || norm(x.name) === norm(ref));
    if (!t) throw new Error(`Unknown issue type "${ref}". Available: ${p.types.map((x: any) => x.name).join(', ')}`);
    return t.id;
  }

  function resolveCycle(p: any, ref: string): string {
    if (norm(ref) === 'active') {
      const c = p.cycles.find((x: any) => x.status === 'active');
      if (!c) throw new Error(`Project ${p.key} has no active sprint`);
      return c.id;
    }
    const c = p.cycles.find((x: any) => x.id === ref || norm(x.name) === norm(ref));
    if (!c) throw new Error(`Unknown sprint "${ref}". Available: ${p.cycles.map((x: any) => x.name).join(', ') || 'none'}`);
    return c.id;
  }

  /** Resolve label names to ids, creating missing labels when allowed. */
  async function resolveLabels(p: any, names: string[], create: boolean): Promise<string[]> {
    const ids: string[] = [];
    for (const n of names) {
      let l = p.labels.find((x: any) => x.id === n || norm(x.name) === norm(n));
      if (!l) {
        if (!create) throw new Error(`Unknown label "${n}" in ${p.key}`);
        l = await api('POST', `/api/projects/${p.id}/labels`, { name: n, color: '#64748b' });
        p.labels.push(l);
      }
      ids.push(l.id);
    }
    return ids;
  }

  /** Build an issue patch from friendly arguments (names, emails, keys). */
  async function buildPatch(p: any, a: any): Promise<Record<string, unknown>> {
    const patch: Record<string, unknown> = {};
    if (a.title !== undefined) patch.title = a.title;
    if (a.description !== undefined) patch.description = a.description;
    if (a.priority !== undefined) patch.priority = a.priority;
    if (a.estimate !== undefined) patch.estimate = a.estimate;
    if (a.type) patch.type_id = resolveType(p, a.type);
    if (a.state) patch.state_id = resolveState(p, a.state);
    if (a.labels) patch.label_ids = await resolveLabels(p, a.labels, true);
    if (a.assignees) patch.assignee_ids = await Promise.all(a.assignees.map(resolveUser));
    if (a.parent !== undefined) patch.parent_id = a.parent ? (await api('GET', `/api/issues/${encodeURIComponent(a.parent)}`)).id : null;
    if (a.cycle !== undefined) patch.cycle_id = a.cycle && norm(a.cycle) !== 'none' ? resolveCycle(p, a.cycle) : null;
    if (a.due_date !== undefined) patch.due_date = a.due_date;
    return patch;
  }

  // ---------- issue relations ----------

  /** Relation types as seen from the issue they are set on; inverse types are stored as the forward kind on the other issue. */
  const LINK_TYPES = [
    { type: 'relates', label: 'Relates to', kind: 'relates', direction: 'any', aliases: ['relates to', 'related', 'related to', 'relates_to'] },
    { type: 'blocks', label: 'Blocks', kind: 'blocks', direction: 'out', aliases: [] },
    { type: 'blocked_by', label: 'Blocked by', kind: 'blocks', direction: 'in', aliases: ['blocked by', 'is blocked by', 'is_blocked_by'] },
    { type: 'duplicates', label: 'Duplicates', kind: 'duplicates', direction: 'out', aliases: ['duplicate of', 'is duplicate of'] },
    { type: 'duplicated_by', label: 'Duplicated by', kind: 'duplicates', direction: 'in', aliases: ['duplicated by', 'is duplicated by', 'is_duplicated_by'] },
  ] as const;
  type LinkType = (typeof LINK_TYPES)[number];

  function resolveLinkType(ref: string): LinkType {
    const r = norm(ref);
    const t = LINK_TYPES.find((x) => x.type === r || norm(x.label) === r || (x.aliases as readonly string[]).includes(r));
    if (!t) throw new Error(`Unknown relation type "${ref}". Available: ${LINK_TYPES.map((x) => x.type).join(', ')}`);
    return t;
  }

  /** A link of get_issue's `links`, named from the viewed issue's side (e.g. 'blocked_by'). */
  const linkTypeOf = (l: { kind: string; direction: string }) =>
    LINK_TYPES.find((x) => x.kind === l.kind && (x.direction === 'any' || x.direction === l.direction)) ?? LINK_TYPES[0];

  async function issueOrError(key: string): Promise<any> {
    try {
      return await api('GET', `/api/issues/${encodeURIComponent(key)}`);
    } catch (e) {
      if (e instanceof ApiError && / → 404:/.test(e.message)) throw new Error(`Issue ${key} not found`);
      throw e;
    }
  }

  const linkLines = (links: any[]) => links.map((l) => `- ${linkTypeOf(l).label} ${l.issue.key} [${l.issue.state.name}] ${l.issue.title}`);
  const linkData = (links: any[]) => links.map((l) => ({ type: linkTypeOf(l).type, kind: l.kind, direction: l.direction, key: l.issue.key, state: l.issue.state.name, title: l.issue.title }));

  // ---------- formatting ----------

  async function issueTable(issues: any[], numbered = false, withCompleted = false): Promise<string> {
    if (!issues.length) return 'No issues found.';
    const list = await users();
    const rows = issues.map((i, n) =>
      [
        ...(numbered ? [n + 1] : []), i.key, i.type?.name ?? '', `${i.state?.name ?? ''}${i.archived_at ? ' (archived)' : ''}`, i.priority, i.estimate ?? '',
        i.assignee_ids.map((u: string) => userName(list, u)).join(', ') || '—', ...(withCompleted ? [i.completed_at?.slice(0, 10) ?? '—'] : []), i.title.replace(/\|/g, '\\|'),
      ].join(' | '),
    );
    const cols = [...(numbered ? ['#'] : []), 'key', 'type', 'state', 'priority', 'est', 'assignees', ...(withCompleted ? ['completed'] : []), 'title'];
    return [cols.join(' | '), cols.map(() => '---').join(' | '), ...rows].join('\n');
  }

  const stamp = (iso: string) => iso.slice(0, 16).replace('T', ' ');

  const compact = (i: any) => ({
    key: i.key, title: i.title, type: i.type?.name ?? null, state: i.state?.name, state_category: i.state?.category,
    priority: i.priority, estimate: i.estimate, assignee_ids: i.assignee_ids, label_ids: i.label_ids, parent: i.parent?.key ?? null,
    cycle_id: i.cycle_id ?? null, position: i.position, ...(i.archived_at ? { archived: true } : {}),
    created_at: i.created_at ?? null, updated_at: i.updated_at ?? null, completed_at: i.completed_at ?? null,
  });

  // ---------- server ----------

  const priority = z.enum(['urgent', 'high', 'medium', 'low', 'none']);
  const issueFields = {
    description: z.string().optional().describe('Markdown description'),
    type: z.string().optional().describe('Issue type name, e.g. Task, Bug, Story, Epic'),
    priority: priority.optional(),
    estimate: z.number().nullable().optional().describe('Story points / estimate'),
    labels: z.array(z.string()).optional().describe('Label names (missing labels are created)'),
    assignees: z.array(z.string()).optional().describe("Emails, names, user ids or 'me'"),
    parent: z.string().nullable().optional().describe('Parent issue key (e.g. epic CORE-10), null to clear'),
    cycle: z.string().nullable().optional().describe("Sprint: 'active', a sprint name/id, or 'none'"),
    state: z.string().optional().describe("State name (e.g. 'In Review') or category ('done', 'in progress')"),
    due_date: z.string().nullable().optional().describe('YYYY-MM-DD'),
  };

  tool(
    'list_projects',
    { description: 'List Tasklane projects visible to you (key, name, open issue count).', inputSchema: {} },
    handler(async () => {
      const ps = await api<any[]>('GET', '/api/projects');
      const text = ps.map((p) => `- **${p.key}** ${p.name}${p.archived ? ' (archived)' : ''} — ${p.open_count} open, your role: ${p.my_role}`).join('\n') || 'No projects.';
      return { text, data: ps.map((p) => ({ id: p.id, key: p.key, name: p.name, open_count: p.open_count, my_role: p.my_role })) };
    }),
  );

  tool(
    'get_project',
    { description: 'Project details: states (workflow), issue types, labels, sprints and members.', inputSchema: { project: z.string().describe('Project key, e.g. CORE') } },
    handler(async ({ project: key }: { project: string }) => {
      const p = await project(key);
      const text = [
        `# ${p.key} — ${p.name}`,
        p.description,
        `**States:** ${p.states.map((s: any) => `${s.name} [${s.category}]`).join(' → ')}`,
        `**Types:** ${p.types.map((t: any) => t.name).join(', ')}`,
        `**Labels:** ${p.labels.map((l: any) => l.name).join(', ') || 'none'}`,
        `**Sprints:** ${p.cycles.map((c: any) => `${c.name} (${c.status}${c.start_date ? `, ${c.start_date}→${c.end_date}` : ''})`).join('; ') || 'none'}`,
        `**Members:** ${p.members.map((m: any) => `${m.name} <${m.email}> [${m.role}]`).join(', ') || 'workspace members'}`,
        p.repo_url || p.repo_path ? `**Repo:** ${p.repo_url ?? p.repo_path} (base ${p.default_branch})` : '',
      ].filter(Boolean).join('\n');
      return {
        text,
        data: {
          id: p.id, key: p.key, name: p.name,
          states: p.states.map((s: any) => ({ id: s.id, name: s.name, category: s.category })),
          types: p.types.map((t: any) => ({ id: t.id, name: t.name })),
          labels: p.labels.map((l: any) => ({ id: l.id, name: l.name })),
          cycles: p.cycles.map((c: any) => ({ id: c.id, name: c.name, status: c.status })),
          members: p.members.map((m: any) => ({ id: m.id, name: m.name, email: m.email, role: m.role })),
        },
      };
    }),
  );

  tool(
    'search_issues',
    {
      description: "Search issues. All filters optional; combine freely. Each row carries created_at, updated_at and completed_at (when it last moved into a Done/Cancelled state; null while open). Closed issues get archived after a while: a text query or a completed_from/completed_to filter finds them too, a plain listing leaves them out unless you set archived. For a backlog in its manual order use cycle 'none', state_category 'backlog,unstarted,started' and order 'rank'. For everything finished in a period, e.g. Done in November across CORE, DSP and MOB: project 'CORE,DSP,MOB', state_category 'completed', completed_from '2026-11-01', completed_to '2026-11-30' (or use completed_report for a per-developer summary).",
      inputSchema: {
        project: z.string().optional().describe('Project key (comma-separated for several)'),
        query: z.string().optional().describe('Text in title/description, or an issue key'),
        assignee: z.string().optional().describe("'me', 'none', an email or a user id"),
        state_category: z.string().optional().describe('Comma list of: backlog, unstarted, started, completed, cancelled'),
        label: z.array(z.string()).optional().describe('Label names (requires project)'),
        cycle: z.string().optional().describe("'active', 'none' or a sprint id/name (requires project for names)"),
        completed_from: z.string().optional().describe('Only issues completed on or after this day (YYYY-MM-DD, UTC)'),
        completed_to: z.string().optional().describe('Only issues completed on or before this day (YYYY-MM-DD, UTC, inclusive)'),
        archived: z.enum(['exclude', 'include', 'only']).optional().describe("Archived issues: default 'include' when query or a completed date is set, otherwise 'exclude'"),
        order: z.enum(['priority', 'rank', 'updated', 'created', 'completed']).optional().describe("Sort order. 'rank' is the manual order shown in the backlog, sprints and board (lowest position first); 'completed' is newest completion first; default 'priority'"),
        limit: z.number().int().min(1).max(500).optional(),
      },
    },
    handler(async (a: any) => {
      const qs = new URLSearchParams();
      if (a.project) qs.set('project', a.project);
      if (a.query) qs.set('q', a.query);
      if (a.assignee) qs.set('assignee', ['me', 'none'].includes(a.assignee) ? a.assignee : await resolveUser(a.assignee));
      if (a.state_category) qs.set('category', a.state_category);
      let p: any = null;
      if ((a.label?.length || (a.cycle && !['active', 'none'].includes(a.cycle))) && a.project) p = await project(a.project.split(',')[0]);
      if (a.label?.length) {
        if (!p) throw new Error('Filtering by label requires a project');
        qs.set('label', (await resolveLabels(p, a.label, false)).join(','));
      }
      if (a.cycle) qs.set('cycle', ['active', 'none'].includes(a.cycle) ? a.cycle : p ? resolveCycle(p, a.cycle) : a.cycle);
      if (a.completed_from) qs.set('closedFrom', dayStart(a.completed_from));
      if (a.completed_to) qs.set('closedTo', dayStart(a.completed_to, true));
      const byDate = !!(a.completed_from || a.completed_to);
      const archived = a.archived ?? (a.query?.trim() || byDate ? 'include' : 'exclude');
      if (archived !== 'exclude') qs.set('archived', archived === 'only' ? 'true' : 'all');
      qs.set('limit', String(a.limit ?? 50));
      qs.set('orderBy', a.order === 'rank' ? 'position' : (a.order ?? 'priority'));
      const issues = await api<any[]>('GET', `/api/issues?${qs}`);
      // In rank order the rows are numbered, so the list can be compared line by line with another tracker.
      const data = issues.map((i, n) => (a.order === 'rank' ? { rank: n + 1, ...compact(i) } : compact(i)));
      const withCompleted = byDate || a.order === 'completed' || a.state_category?.includes('completed');
      return { text: `${issues.length} issue(s)${a.order === 'rank' ? ', in manual order' : ''}\n\n${await issueTable(issues, a.order === 'rank', withCompleted)}`, data };
    }),
  );

  tool(
    'completed_report',
    {
      description:
        "Completed work for a month or date range, per developer: every issue that moved into a Done (completed) state in the period, archived ones included, listed under each assignee with issue count and story points, plus overall and per-project totals. E.g. 'report November' → month 'november'. Periods are whole UTC days. Cancelled issues are left out. An issue with several assignees is listed (and counted) under each of them; the overall totals count it once.",
      inputSchema: {
        month: z.string().optional().describe("'2026-11', 'november', 'nov 2026', 'this month' or 'last month' (a month name alone means its latest occurrence). Default: last month"),
        from: z.string().optional().describe('Start day YYYY-MM-DD (inclusive), instead of month'),
        to: z.string().optional().describe('End day YYYY-MM-DD (inclusive), instead of month; default today'),
        project: z.string().optional().describe('Project key, comma-separated for several (e.g. CORE,DSP,MOB). Default: all projects you can see'),
        assignee: z.string().optional().describe("Only this developer: 'me', an email, name or user id"),
      },
    },
    handler(async (a: any) => {
      let period: { from: string; to: string; label: string };
      if (a.from || a.to) {
        if (a.month) throw new Error('Pass either month or from/to, not both');
        const today = isoDay(Date.now());
        const fromDay = a.from ?? `${(a.to ?? today).slice(0, 7)}-01`;
        const toDay = a.to ?? today;
        period = { from: dayStart(fromDay), to: dayStart(toDay, true), label: `${fromDay} → ${toDay}` };
        if (period.from >= period.to) throw new Error('from must be on or before to');
      } else {
        period = monthRange(a.month ?? 'last month');
      }
      const lastDay = isoDay(Date.parse(period.to) - DAY_MS);
      const qs = new URLSearchParams({ category: 'completed', closedFrom: period.from, closedTo: period.to, archived: 'all', orderBy: 'completed' });
      if (a.project) qs.set('project', a.project);
      const onlyId = a.assignee ? await resolveUser(a.assignee) : null;
      if (onlyId) qs.set('assignee', onlyId);
      const PAGE = 1000;
      const issues: any[] = [];
      for (let offset = 0; ; offset += PAGE) {
        qs.set('limit', String(PAGE));
        qs.set('offset', String(offset));
        const page = await api<any[]>('GET', `/api/issues?${qs}`);
        issues.push(...page);
        if (page.length < PAGE) break;
      }
      issues.sort((x, y) => (x.completed_at < y.completed_at ? -1 : x.completed_at > y.completed_at ? 1 : 0));
      const list = await users();

      type Bucket = { id: string | null; name: string; email: string | null; items: any[] };
      const buckets = new Map<string, Bucket>();
      for (const i of issues) {
        const ids: (string | null)[] = i.assignee_ids.length ? i.assignee_ids : [null];
        for (const uid of ids) {
          if (onlyId && uid !== onlyId) continue;
          const k = uid ?? '';
          if (!buckets.has(k)) {
            const u = uid ? list.find((x) => x.id === uid) : null;
            buckets.set(k, { id: uid, name: uid ? (u?.name ?? uid) : 'Unassigned', email: u?.email ?? null, items: [] });
          }
          buckets.get(k)!.items.push(i);
        }
      }
      const sum = (xs: any[]) => {
        const points = xs.reduce((n, i) => n + (i.estimate ?? 0), 0);
        return { issues: xs.length, points: Math.round(points * 100) / 100, unestimated: xs.filter((i) => i.estimate == null).length };
      };
      const projectOf = (i: any) => String(i.key).replace(/-\d+$/, '');
      const devs = [...buckets.values()]
        .map((b) => ({ ...b, ...sum(b.items) }))
        .sort((x, y) => (x.id === null ? 1 : y.id === null ? -1 : y.points - x.points || y.issues - x.issues || x.name.localeCompare(y.name)));
      const totals = sum(issues);
      const byProject = [...new Set(issues.map(projectOf))].sort().map((k) => ({ project: k, ...sum(issues.filter((i) => projectOf(i) === k)) }));
      const shared = issues.filter((i) => i.assignee_ids.length > 1).length;

      const fmtTotals = (t: { issues: number; points: number; unestimated: number }) =>
        `${t.issues} issue${t.issues === 1 ? '' : 's'} · ${t.points} pts${t.unestimated ? ` (${t.unestimated} unestimated)` : ''}`;
      const item = (i: any) => ({
        key: i.key, title: i.title, type: i.type?.name ?? null, project: projectOf(i), estimate: i.estimate,
        completed_at: i.completed_at, state: i.state?.name, ...(i.archived_at ? { archived: true } : {}),
      });
      const lines = [
        `# Completed: ${period.label}`,
        `**Period:** ${period.from.slice(0, 10)} → ${lastDay} (UTC) · **Projects:** ${a.project ?? 'all'}${onlyId ? ` · **Developer:** ${userName(list, onlyId)}` : ''}`,
        `**Total:** ${fmtTotals(totals)}${byProject.length > 1 ? ` · ${byProject.map((p) => `${p.project}: ${p.issues} / ${p.points} pts`).join(', ')}` : ''}`,
      ];
      if (shared) lines.push(`_${shared} issue(s) have several assignees and appear under each of them; the total counts them once._`);
      if (!issues.length) lines.push('', 'No issues were completed in this period.');
      else {
        lines.push('', 'developer | issues | points | unestimated', '--- | --- | --- | ---', ...devs.map((d) => `${d.name} | ${d.issues} | ${d.points} | ${d.unestimated}`), `**Total** | **${totals.issues}** | **${totals.points}** | **${totals.unestimated}**`);
        for (const d of devs) {
          lines.push('', `## ${d.name} — ${fmtTotals(d)}`, 'key | type | est | completed | title', '--- | --- | --- | --- | ---');
          lines.push(...d.items.map((i) => `${i.key} | ${i.type?.name ?? ''} | ${i.estimate ?? '—'} | ${i.completed_at.slice(0, 10)} | ${i.title.replace(/\|/g, '\\|')}${i.archived_at ? ' (archived)' : ''}`));
        }
      }
      return {
        text: lines.filter((l) => l !== null).join('\n'),
        data: {
          period: { label: period.label, from: period.from.slice(0, 10), to: lastDay },
          projects: a.project ? a.project.split(',').map((k: string) => k.trim()) : 'all',
          totals: { ...totals, by_project: byProject },
          developers: devs.map((d) => ({ id: d.id, name: d.name, email: d.email, issues: d.issues, points: d.points, unestimated: d.unestimated, items: d.items.map(item) })),
        },
      };
    }),
  );

  tool(
    'get_issue',
    {
      description:
        'Full issue: description, properties, created/updated/completed timestamps, state history (each status change with when and who), sub-issues, links, comments, Claude runs, and development (Forgejo branches, commits and pull requests that mention the key). Use the development section to find where the work lives before creating a branch.',
      inputSchema: { key: z.string().describe('Issue key, e.g. CORE-12') },
    },
    handler(async ({ key }: { key: string }) => {
      const [i, timeline, list, dev] = await Promise.all([
        api('GET', `/api/issues/${encodeURIComponent(key)}`),
        api<any[]>('GET', `/api/issues/${encodeURIComponent(key)}/timeline`),
        users(),
        api('GET', `/api/issues/${encodeURIComponent(key)}/development`).catch(() => null),
      ]);
      const p = await project(i.project_id);
      const labels = i.label_ids.map((l: string) => p.labels.find((x: any) => x.id === l)?.name ?? l);
      const cycle = i.cycle_id ? p.cycles.find((c: any) => c.id === i.cycle_id)?.name : null;
      const lines = [
        `# ${i.key}: ${i.title}`,
        `**Type:** ${i.type?.name ?? '—'} · **State:** ${i.state.name} · **Priority:** ${i.priority} · **Estimate:** ${i.estimate ?? '—'}`,
        `**Assignees:** ${i.assignee_ids.map((u: string) => userName(list, u)).join(', ') || '—'} · **Reporter:** ${i.reporter_id ? userName(list, i.reporter_id) : '—'}`,
        `**Labels:** ${labels.join(', ') || '—'} · **Sprint:** ${cycle ?? '—'} · **Parent:** ${i.parent ? `${i.parent.key} ${i.parent.title}` : '—'}`,
        i.due_date ? `**Due:** ${i.due_date}` : '',
        `**Created:** ${stamp(i.created_at)} · **Updated:** ${stamp(i.updated_at)} · **Completed:** ${i.completed_at ? stamp(i.completed_at) : '—'}${i.archived_at ? ` · **Archived:** ${stamp(i.archived_at)}` : ''}`,
        `**URL:** ${BASE}/issue/${i.key}`,
        '',
        '## Description',
        i.description || '_(empty)_',
      ];
      if (i.children?.length) lines.push('', '## Sub-issues', ...i.children.map((c: any) => `- ${c.key} [${c.state.name}] ${c.title}`));
      if (i.links?.length) lines.push('', '## Links', ...linkLines(i.links));
      const stateName = (sid: string | null) => (sid ? (p.states.find((s: any) => s.id === sid)?.name ?? sid) : null);
      const history = timeline
        .filter((t) => t.item === 'activity' && t.field === 'state_id')
        .map((t) => ({ at: t.created_at, by: t.actor_id ? userName(list, t.actor_id) : null, from: t.old_state_name ?? stateName(t.old_value), to: t.new_state_name ?? stateName(t.new_value) }));
      if (history.length) lines.push('', '## State history', ...history.map((h) => `- ${stamp(h.at)} ${h.from ?? '?'} → **${h.to ?? '?'}**${h.by ? ` (${h.by})` : ''}`));
      const comments = timeline.filter((t) => t.item === 'comment');
      if (comments.length) lines.push('', '## Comments', ...comments.map((c) => `**${c.author_id ? userName(list, c.author_id) : c.source}** (${c.created_at.slice(0, 16).replace('T', ' ')}):\n${c.body}\n`));
      const development = dev
        ? {
            pull_requests: dev.pull_requests.map((p: any) => ({ repo: p.repo, number: Number(p.ref), title: p.title, state: p.state, head: p.head, base: p.base, url: p.url })),
            branches: dev.branches.map((b: any) => ({ repo: b.repo, name: b.ref, url: b.url, sha: b.sha })),
            commits: dev.commits.map((c: any) => ({ repo: c.repo, sha: c.ref, message: c.title, author: c.author_name, date: c.occurred_at, branch: c.head, url: c.url })),
          }
        : null;
      if (development && (development.pull_requests.length || development.branches.length || development.commits.length)) {
        lines.push('', '## Development (Forgejo)');
        for (const p of development.pull_requests) lines.push(`- PR ${p.repo}#${p.number} **${p.state}** ${p.title} (${p.head} → ${p.base}) ${p.url}`);
        for (const b of development.branches) lines.push(`- Branch ${b.repo} \`${b.name}\``);
        for (const c of development.commits.slice(0, 20)) lines.push(`- Commit ${c.repo}@${String(c.sha).slice(0, 8)} ${c.message}${c.author ? ` — ${c.author}` : ''}`);
        if (development.commits.length > 20) lines.push(`- …and ${development.commits.length - 20} more commits`);
      } else if (dev?.configured) {
        lines.push('', '## Development (Forgejo)', `No branches, commits or pull requests mention ${i.key} yet. Suggested branch: \`${dev.suggested_branch}\`${dev.default_repo ? ` in ${dev.default_repo}` : ''} (create_branch).`);
      }
      const runs = timeline.filter((t) => t.item === 'run');
      if (runs.length) lines.push('', '## Claude runs', ...runs.map((r) => `- ${r.id} ${r.mode} **${r.status}**${r.pr_url ? ` PR: ${r.pr_url}` : ''}${r.cost_usd != null ? ` ($${r.cost_usd.toFixed(2)})` : ''}`));
      // Clients that receive structuredContent show the model only that, never the text above,
      // so everything the text carries has to be in the data as well.
      const data = {
        ...compact(i), description: i.description, labels, cycle,
        url: `${BASE}/issue/${i.key}`,
        assignees: i.assignee_ids.map((u: string) => userName(list, u)),
        reporter: i.reporter_id ? userName(list, i.reporter_id) : null,
        due_date: i.due_date ?? null,
        archived_at: i.archived_at ?? null,
        state_history: history,
        sub_issues: (i.children ?? []).map((c: any) => ({ key: c.key, state: c.state.name, title: c.title })),
        links: linkData(i.links ?? []),
        comments: comments.map((c) => ({ id: c.id, author: c.author_id ? userName(list, c.author_id) : c.source, created_at: c.created_at, body: c.body })),
        claude_runs: runs.map((r) => ({ id: r.id, mode: r.mode, status: r.status, pr_url: r.pr_url ?? null, cost_usd: r.cost_usd ?? null })),
        development,
      };
      return { text: lines.filter((l) => l !== null).join('\n'), data };
    }),
  );

  tool(
    'create_issue',
    {
      description:
        'Create an issue. Names are resolved to ids (types, states, labels, users, sprints). To relate it to other issues pass links (or use link_issues afterwards) instead of writing "Relates to …" in the description.',
      inputSchema: {
        project: z.string().describe('Project key'),
        title: z.string(),
        ...issueFields,
        links: z
          .array(z.object({ type: z.string().describe('relates, blocks, blocked_by, duplicates or duplicated_by'), target: z.string().describe('Issue key, any project') }))
          .optional()
          .describe('Relations to create with the issue, e.g. [{"type":"relates","target":"DSP-292"}]'),
      },
    },
    handler(async (a: any) => {
      const p = await project(a.project);
      // Check the relations before creating anything, so a typo doesn't leave a half-linked issue behind.
      const links = (a.links ?? []).map((l: any) => ({ type: resolveLinkType(l.type), target: l.target }));
      for (const l of links) await issueOrError(l.target);
      const body = { ...(await buildPatch(p, a)), title: a.title };
      const i = await api('POST', `/api/projects/${p.id}/issues`, body);
      const failed: string[] = [];
      for (const l of links) {
        try {
          await api('POST', `/api/issues/${encodeURIComponent(i.key)}/links`, { target: l.target, kind: l.type.type });
        } catch (e: any) {
          failed.push(`${l.type.label} ${l.target}: ${e.message}`);
        }
      }
      const created = `Created **${i.key}**: ${i.title} [${i.state.name}] — ${BASE}/issue/${i.key}`;
      if (!links.length) return { text: created, data: compact(i) };
      const now = await api('GET', `/api/issues/${encodeURIComponent(i.key)}`);
      const text = [
        created,
        now.links.length ? `Linked: ${now.links.map((l: any) => `${linkTypeOf(l).label} ${l.issue.key}`).join(', ')}` : '',
        // The issue exists either way; flag the call as failed so the missing links aren't overlooked.
        failed.length ? `Could not link (the issue was created; retry with link_issues): ${failed.join('; ')}` : '',
      ].filter(Boolean).join('\n');
      return { text, data: { ...compact(i), links: linkData(now.links), ...(failed.length ? { link_errors: failed } : {}) }, ...(failed.length ? { isError: true } : {}) };
    }),
  );

  tool(
    'update_issue',
    {
      description: 'Update fields of an issue. Only the fields you pass change. labels/assignees replace the current set. Relations to other issues are set with link_issues / unlink_issues.',
      inputSchema: { key: z.string(), title: z.string().optional(), ...issueFields },
    },
    handler(async (a: any) => {
      const cur = await api('GET', `/api/issues/${encodeURIComponent(a.key)}`);
      const p = await project(cur.project_id);
      const patch = await buildPatch(p, a);
      if (!Object.keys(patch).length) return 'Nothing to update.';
      const i = await api('PATCH', `/api/issues/${encodeURIComponent(a.key)}`, patch);
      return { text: `Updated **${i.key}** (${Object.keys(patch).join(', ')}) — state ${i.state.name}`, data: compact(i) };
    }),
  );

  tool(
    'move_issue',
    {
      description:
        "Change an issue's place in the manual order (backlog, sprint and board all use it): put it directly before or after another issue of the same project. Does not change its sprint or state.",
      inputSchema: {
        key: z.string().describe('Issue to move'),
        before: z.string().optional().describe('Key of the issue it should sit directly above'),
        after: z.string().optional().describe('Key of the issue it should sit directly below'),
      },
    },
    handler(async ({ key, before, after }: { key: string; before?: string; after?: string }) => {
      if (!!before === !!after) throw new Error('Pass exactly one of before / after');
      const cur = await api('GET', `/api/issues/${encodeURIComponent(key)}`);
      await api('POST', `/api/projects/${cur.project_id}/issues/reorder`, { key, before, after });
      const i = await api('GET', `/api/issues/${encodeURIComponent(key)}`);
      return { text: `Moved **${i.key}** ${before ? `before ${before}` : `after ${after}`}.`, data: compact(i) };
    }),
  );

  tool(
    'move_to_project',
    {
      description:
        'Move one or more issues to another project (migrate them). Each gets a new key in the target project; comments, activity, attachments, worklogs, links and Claude runs come along. State, type and labels are matched by name; the sprint is dropped.',
      inputSchema: {
        keys: z.array(z.string()).min(1).max(500).describe('Keys of the issues to move'),
        project: z.string().describe('Key of the target project'),
      },
    },
    handler(async ({ keys, project: target }: { keys: string[]; project: string }) => {
      const unique = [...new Set(keys)];
      const moved = await api('POST', '/api/issues/bulk-move', { ids: unique, project: target });
      return { text: `Moved ${unique.length} issue(s) to ${target}: ${unique.map((k, n) => `${k} → **${moved[n].key}**`).join(', ')}`, data: moved.map(compact) };
    }),
  );

  tool(
    'reorder_issues',
    {
      description:
        "Put issues of one project into exactly the given order, top first, in a single call (e.g. to mirror a whole backlog from another tracker). The listed issues trade places among themselves; issues you leave out keep their position. Check the result with search_issues order 'rank'.",
      inputSchema: { project: z.string().describe('Project key'), keys: z.array(z.string()).min(2).max(5000).describe('Issue keys in the wanted order, top first') },
    },
    handler(async ({ project: key, keys }: { project: string; keys: string[] }) => {
      const p = await project(key);
      const r = await api('POST', `/api/projects/${p.id}/issues/reorder`, { keys });
      return { text: `Reordered ${keys.length} issue(s) in ${p.key}; ${r.moved} changed position.`, data: r };
    }),
  );

  tool(
    'transition_issue',
    {
      description: "Move an issue to another state, by state name ('In Review') or category ('done', 'in progress', 'todo').",
      inputSchema: { key: z.string(), state: z.string() },
    },
    handler(async ({ key, state }: { key: string; state: string }) => {
      const cur = await api('GET', `/api/issues/${encodeURIComponent(key)}`);
      const p = await project(cur.project_id);
      const i = await api('PATCH', `/api/issues/${encodeURIComponent(key)}`, { state_id: resolveState(p, state) });
      return { text: `${i.key}: ${cur.state.name} → **${i.state.name}**`, data: compact(i) };
    }),
  );

  tool(
    'add_comment',
    { description: 'Add a markdown comment to an issue. Mention people with @handle (email local part).', inputSchema: { key: z.string(), body: z.string() } },
    handler(async ({ key, body }: { key: string; body: string }) => {
      const c = await api('POST', `/api/issues/${encodeURIComponent(key)}/comments`, { body });
      return { text: `Comment added to ${key}.`, data: { id: c.id } };
    }),
  );

  tool(
    'list_link_types',
    { description: 'Relation types for link_issues / unlink_issues, with the label each issue shows.', inputSchema: {} },
    handler(async () => {
      const data = LINK_TYPES.map((t) => ({ type: t.type, label: t.label, inverse: linkTypeOf({ kind: t.kind, direction: t.direction === 'out' ? 'in' : t.direction === 'in' ? 'out' : 'any' }).type }));
      return { text: data.map((t) => `- **${t.type}** — "${t.label}" (the other issue shows ${t.inverse})`).join('\n'), data };
    }),
  );

  tool(
    'link_issues',
    {
      description:
        'Relate two issues (any projects you can see; you need member access to the first). The relation shows on both issues, e.g. key blocks target ⇒ target is blocked by key. Linking twice is harmless. Use this instead of writing "Relates to …" or "Blocked by …" in descriptions.',
      inputSchema: {
        key: z.string().describe('Issue key, e.g. CORE-12'),
        target: z.string().describe('The other issue, e.g. DSP-292'),
        type: z.string().describe('relates, blocks, blocked_by, duplicates or duplicated_by (from the first issue\'s side); see list_link_types'),
      },
    },
    handler(async ({ key, target, type }: { key: string; target: string; type: string }) => {
      const t = resolveLinkType(type);
      await issueOrError(key);
      await issueOrError(target);
      const r = await api('POST', `/api/issues/${encodeURIComponent(key)}/links`, { target, kind: t.type });
      const i = await api('GET', `/api/issues/${encodeURIComponent(key)}`);
      return {
        text: `${r.created ? 'Linked' : 'Already linked'}: ${i.key} ${t.label.toLowerCase()} ${target}.\n\nLinks of ${i.key}:\n${linkLines(i.links).join('\n')}`,
        data: { key: i.key, target, type: t.type, created: r.created, links: linkData(i.links) },
      };
    }),
  );

  tool(
    'unlink_issues',
    {
      description: 'Remove the relation between two issues (on both sides). Without type, every relation between them goes.',
      inputSchema: {
        key: z.string(),
        target: z.string(),
        type: z.string().optional().describe('relates, blocks, blocked_by, duplicates or duplicated_by (from the first issue\'s side)'),
      },
    },
    handler(async ({ key, target, type }: { key: string; target: string; type?: string }) => {
      const t = type ? resolveLinkType(type) : null;
      const i = await issueOrError(key);
      const other = await issueOrError(target);
      const matches = i.links.filter((l: any) => l.issue.id === other.id && (!t || linkTypeOf(l).type === t.type));
      if (!matches.length) throw new Error(`${i.key} has no ${t ? `"${t.type}" ` : ''}relation to ${other.key}`);
      for (const l of matches) await api('DELETE', `/api/issues/${encodeURIComponent(i.key)}/links/${encodeURIComponent(l.id)}`);
      const removed = matches.map((l: any) => linkTypeOf(l).type);
      return { text: `Removed ${removed.join(', ')} between ${i.key} and ${other.key}.`, data: { key: i.key, target: other.key, removed } };
    }),
  );

  tool(
    'list_cycles',
    { description: 'List the sprints (cycles) of a project.', inputSchema: { project: z.string() } },
    handler(async ({ project: key }: { project: string }) => {
      const p = await project(key);
      if (!p.cycles.length) return `${p.key} has no sprints.`;
      return {
        text: p.cycles.map((c: any) => `- **${c.name}** [${c.status}] ${c.start_date ?? '?'} → ${c.end_date ?? '?'}${c.goal ? ` — ${c.goal}` : ''} (id ${c.id})`).join('\n'),
        data: p.cycles,
      };
    }),
  );

  tool(
    'get_active_sprint',
    { description: "Issues in the project's active sprint, grouped by state.", inputSchema: { project: z.string() } },
    handler(async ({ project: key }: { project: string }) => {
      const p = await project(key);
      const c = p.cycles.find((x: any) => x.status === 'active');
      if (!c) return `${p.key} has no active sprint.`;
      const issues = await api<any[]>('GET', `/api/issues?project=${encodeURIComponent(p.key)}&cycle=${c.id}&limit=500`);
      const parts = [`# ${c.name} (${c.start_date} → ${c.end_date})${c.goal ? `\nGoal: ${c.goal}` : ''}`];
      const pts = (xs: any[]) => xs.reduce((a, i) => a + (i.estimate ?? 0), 0);
      parts.push(`${issues.length} issues, ${pts(issues)} pts; done ${pts(issues.filter((i) => i.state.category === 'completed'))} pts`);
      for (const s of p.states) {
        const inState = issues.filter((i) => i.state_id === s.id);
        if (inState.length) parts.push(`\n## ${s.name} (${inState.length})\n${await issueTable(inState)}`);
      }
      return { text: parts.join('\n'), data: { cycle: c, issues: issues.map(compact) } };
    }),
  );

  // ---------- Forgejo: branches for issues ----------

  tool(
    'list_repos',
    { description: 'Forgejo repositories (owner/name) Tasklane can see, for create_branch / link_branch.', inputSchema: { query: z.string().optional().describe('Filter by name') } },
    handler(async ({ query }: { query?: string }) => {
      const repos = await api<any[]>('GET', `/api/forgejo/repos${query ? `?q=${encodeURIComponent(query)}` : ''}`);
      return { text: repos.length ? repos.map((r) => `- ${r.full_name}${r.archived ? ' (archived)' : ''} — default branch ${r.default_branch ?? '?'}`).join('\n') : 'No repositories found.', data: repos };
    }),
  );

  tool(
    'list_branches',
    { description: 'Branches of a Forgejo repository, newest first.', inputSchema: { repo: z.string().describe('owner/name'), query: z.string().optional() } },
    handler(async ({ repo, query }: { repo: string; query?: string }) => {
      const list = await api<any[]>('GET', `/api/forgejo/branches?repo=${encodeURIComponent(repo)}${query ? `&q=${encodeURIComponent(query)}` : ''}`);
      return { text: list.length ? list.slice(0, 100).map((b) => `- ${b.name} (${String(b.updated_at ?? '').slice(0, 10)}) ${b.message}`).join('\n') : 'No branches found.', data: list.slice(0, 200) };
    }),
  );

  tool(
    'create_branch',
    {
      description:
        "Create the issue's feature branch on Forgejo and link it to the issue. Defaults: the project's default repository, that repository's default branch as base, and the name feature/<KEY>-<title-slug>. Check get_issue's development section first: if a branch already exists, use it instead.",
      inputSchema: {
        key: z.string().describe('Issue key, e.g. CORE-12'),
        repo: z.string().optional().describe('owner/name; defaults to the project default'),
        base: z.string().optional().describe('Branch to start from'),
        name: z.string().optional().describe('Branch name; keep the issue key in it so commits and PRs link automatically'),
      },
    },
    handler(async ({ key, repo, base, name }: { key: string; repo?: string; base?: string; name?: string }) => {
      const r = await api('POST', `/api/issues/${encodeURIComponent(key)}/development/branches`, { repo, base, name });
      return { text: `Created branch \`${r.branch}\` in ${r.repo} from ${r.base} and linked it to ${key}.\nCheck it out: git fetch origin && git switch ${r.branch}\n${r.url}`, data: r };
    }),
  );

  tool(
    'link_branch',
    {
      description: 'Link an existing Forgejo branch to an issue (for branches whose name does not contain the key). Pull requests from that branch are linked too.',
      inputSchema: { key: z.string(), repo: z.string().describe('owner/name'), branch: z.string() },
    },
    handler(async ({ key, repo, branch }: { key: string; repo: string; branch: string }) => {
      const r = await api('POST', `/api/issues/${encodeURIComponent(key)}/development/links`, { repo, branch });
      return { text: `Linked ${r.repo} \`${r.branch}\` to ${key}.`, data: r };
    }),
  );

  tool(
    'run_claude',
    {
      description: "Ask Tasklane's server-side Claude to work on an issue: 'implement' opens a PR, 'plan' posts an implementation plan comment.",
      inputSchema: { key: z.string(), mode: z.enum(['implement', 'plan']).optional(), instructions: z.string().optional() },
    },
    handler(async ({ key, mode, instructions }: { key: string; mode?: string; instructions?: string }) => {
      const r = await api('POST', `/api/issues/${encodeURIComponent(key)}/claude/runs`, { mode: mode ?? 'implement', instructions });
      const runId = r.id ?? r.runId;
      return { text: `Claude run ${runId} queued for ${key} (${mode ?? 'implement'}). Poll with get_claude_run.`, data: r };
    }),
  );

  tool(
    'get_claude_run',
    { description: 'Status, summary, PR link and recent log events of a Claude run.', inputSchema: { runId: z.string() } },
    handler(async ({ runId }: { runId: string }) => {
      const r = await api('GET', `/api/claude/runs/${encodeURIComponent(runId)}`);
      const events: any[] = r.events ?? [];
      const lines = [
        `**Run ${r.id}** — ${r.status} (${r.mode})${r.branch ? ` on \`${r.branch}\`` : ''}`,
        r.pr_url ? `PR: ${r.pr_url}` : '',
        r.cost_usd != null ? `Cost: $${Number(r.cost_usd).toFixed(2)}, turns: ${r.num_turns}` : '',
        r.error ? `Error: ${r.error}` : '',
        r.summary ? `\n${r.summary}` : '',
        events.length ? `\nLast events:\n${events.slice(-15).map((e) => `- [${e.kind}] ${String(e.text).slice(0, 200)}`).join('\n')}` : '',
      ];
      return { text: lines.filter(Boolean).join('\n'), data: { ...r, events: events.slice(-50) } };
    }),
  );

  tool(
    'log_work',
    { description: 'Log time spent on an issue.', inputSchema: { key: z.string(), minutes: z.number().int().positive(), note: z.string().optional() } },
    handler(async ({ key, minutes, note }: { key: string; minutes: number; note?: string }) => {
      await api('POST', `/api/issues/${encodeURIComponent(key)}/worklogs`, { minutes, note: note ?? '' });
      return `Logged ${minutes} min on ${key}.`;
    }),
  );
}
