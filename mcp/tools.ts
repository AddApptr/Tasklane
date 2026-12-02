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

type ToolResult = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

/** Wrap a tool body so API errors become isError results instead of protocol errors. */
function handler<A>(fn: (args: A) => Promise<string | { text: string; data?: unknown }>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      const out = await fn(args);
      if (typeof out === 'string') return { content: [{ type: 'text', text: out }] };
      return {
        content: [{ type: 'text', text: out.text }],
        ...(out.data !== undefined ? { structuredContent: { result: out.data } } : {}),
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

  // ---------- formatting ----------

  async function issueTable(issues: any[]): Promise<string> {
    if (!issues.length) return 'No issues found.';
    const list = await users();
    const rows = issues.map((i) =>
      [i.key, i.type?.name ?? '', i.state?.name ?? '', i.priority, i.estimate ?? '', i.assignee_ids.map((u: string) => userName(list, u)).join(', ') || '—', i.title.replace(/\|/g, '\\|')].join(' | '),
    );
    return ['key | type | state | priority | est | assignees | title', '--- | --- | --- | --- | --- | --- | ---', ...rows].join('\n');
  }

  const compact = (i: any) => ({
    key: i.key, title: i.title, type: i.type?.name ?? null, state: i.state?.name, state_category: i.state?.category,
    priority: i.priority, estimate: i.estimate, assignee_ids: i.assignee_ids, label_ids: i.label_ids, parent: i.parent?.key ?? null,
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
      description: 'Search issues. All filters optional; combine freely.',
      inputSchema: {
        project: z.string().optional().describe('Project key (comma-separated for several)'),
        query: z.string().optional().describe('Text in title/description, or an issue key'),
        assignee: z.string().optional().describe("'me', 'none', an email or a user id"),
        state_category: z.string().optional().describe('Comma list of: backlog, unstarted, started, completed, cancelled'),
        label: z.array(z.string()).optional().describe('Label names (requires project)'),
        cycle: z.string().optional().describe("'active', 'none' or a sprint id/name (requires project for names)"),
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
      qs.set('limit', String(a.limit ?? 50));
      qs.set('orderBy', 'priority');
      const issues = await api<any[]>('GET', `/api/issues?${qs}`);
      return { text: `${issues.length} issue(s)\n\n${await issueTable(issues)}`, data: issues.map(compact) };
    }),
  );

  tool(
    'get_issue',
    { description: 'Full issue: description, properties, sub-issues, links, comments, activity and Claude runs.', inputSchema: { key: z.string().describe('Issue key, e.g. CORE-12') } },
    handler(async ({ key }: { key: string }) => {
      const [i, timeline, list] = await Promise.all([
        api('GET', `/api/issues/${encodeURIComponent(key)}`),
        api<any[]>('GET', `/api/issues/${encodeURIComponent(key)}/timeline`),
        users(),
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
        `**URL:** ${BASE}/issue/${i.key}`,
        '',
        '## Description',
        i.description || '_(empty)_',
      ];
      if (i.children?.length) lines.push('', '## Sub-issues', ...i.children.map((c: any) => `- ${c.key} [${c.state.name}] ${c.title}`));
      if (i.links?.length) lines.push('', '## Links', ...i.links.map((l: any) => `- ${l.direction === 'out' ? l.kind : `${l.kind} (inverse)`} ${l.issue.key} [${l.issue.state.name}] ${l.issue.title}`));
      const comments = timeline.filter((t) => t.item === 'comment');
      if (comments.length) lines.push('', '## Comments', ...comments.map((c) => `**${c.author_id ? userName(list, c.author_id) : c.source}** (${c.created_at.slice(0, 16).replace('T', ' ')}):\n${c.body}\n`));
      const runs = timeline.filter((t) => t.item === 'run');
      if (runs.length) lines.push('', '## Claude runs', ...runs.map((r) => `- ${r.id} ${r.mode} **${r.status}**${r.pr_url ? ` PR: ${r.pr_url}` : ''}${r.cost_usd != null ? ` ($${r.cost_usd.toFixed(2)})` : ''}`));
      return { text: lines.filter((l) => l !== null).join('\n'), data: { ...compact(i), description: i.description, labels, cycle } };
    }),
  );

  tool(
    'create_issue',
    {
      description: 'Create an issue. Names are resolved to ids (types, states, labels, users, sprints).',
      inputSchema: { project: z.string().describe('Project key'), title: z.string(), ...issueFields },
    },
    handler(async (a: any) => {
      const p = await project(a.project);
      const body = { ...(await buildPatch(p, a)), title: a.title };
      const i = await api('POST', `/api/projects/${p.id}/issues`, body);
      return { text: `Created **${i.key}**: ${i.title} [${i.state.name}] — ${BASE}/issue/${i.key}`, data: compact(i) };
    }),
  );

  tool(
    'update_issue',
    {
      description: 'Update fields of an issue. Only the fields you pass change. labels/assignees replace the current set.',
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
