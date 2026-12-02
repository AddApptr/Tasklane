import { QueryClient, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';

// ---------- Types (mirror the server DTOs) ----------
export type OrgRole = 'owner' | 'admin' | 'member' | 'guest';
export type ProjectRole = 'admin' | 'member' | 'viewer';
export type Priority = 'urgent' | 'high' | 'medium' | 'low' | 'none';
export type StateCategory = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';

export interface User {
  id: string;
  email: string;
  name: string;
  role: OrgRole;
  color: string;
  avatar_url?: string | null;
  slack_user_id: string | null;
  active: number;
  is_bot: number;
  created_at?: string;
}
export interface State { id: string; project_id: string; name: string; color: string; category: StateCategory; position: number }
export interface IssueType { id: string; project_id: string; name: string; icon: string; color: string; is_epic: number; is_subtask: number; position: number }
export interface Label { id: string; project_id: string; name: string; color: string }
export interface Cycle { id: string; project_id: string; name: string; goal: string; status: 'planned' | 'active' | 'completed'; start_date: string | null; end_date: string | null; completed_at: string | null; created_at: string }
export interface Epic { id: string; project_id: string; number: number; key: string; title: string; color: string | null; start_date: string | null; due_date: string | null; updated_at: string; state_name: string; state_color: string; state_category: StateCategory; lead_id: string | null; total: number; done: number }
export interface ProjectMember { id: string; name: string; email: string; color: string; avatar_url?: string | null; org_role: OrgRole; role: ProjectRole }

export interface Project {
  id: string;
  key: string;
  name: string;
  description: string;
  color: string;
  lead_id: string | null;
  is_private: number;
  archived: number;
  estimate_scale: 'fibonacci' | 'linear' | 'tshirt' | 'hours';
  slack_webhook_url?: string | null;
  slack_webhook_configured: boolean;
  slack_channel_id: string | null;
  slack_events: string[];
  repo_url: string | null;
  repo_path: string | null;
  default_branch: string;
  claude_instructions: string;
  claude_min_role: 'admin' | 'member';
  claude_trigger_label_id: string | null;
  claude_done_state_id: string | null;
  claude_open_pr: number;
  intake_enabled: number;
  auto_archive_months: number | null;
  /** Set when this project is an aggregated board over other projects. */
  source_project_ids: string[] | null;
  /** 'emoji:…' | 'lucide:Name' | 'image:<asset id>' | null (key initials). */
  icon: string | null;
  /** 'preset:name' | 'color:#hex' | 'image:<asset id>' | null (plain board). */
  background: string | null;
  /** Forgejo: repository "Create branch" suggests (owner/name), and the state issues move to when their PR opens/merges/closes. */
  dev_repo: string | null;
  dev_sync_states: number;
  /** Review newly opened pull requests with Claude, on the PR author's seat. */
  dev_claude_review: number;
  dev_state_pr_opened_id: string | null;
  dev_state_pr_merged_id: string | null;
  dev_state_pr_closed_id: string | null;
  my_role: ProjectRole | null;
  open_count?: number;
}
export interface ProjectDetail extends Project {
  states: State[];
  types: IssueType[];
  labels: Label[];
  cycles: Cycle[];
  members: ProjectMember[];
}

export interface Issue {
  id: string;
  project_id: string;
  project_key: string;
  key: string;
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
  intake_status: 'pending' | 'accepted' | 'declined' | 'snoozed' | 'duplicate' | null;
  intake_source: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  state: { id: string; name: string; color: string; category: StateCategory };
  type: { id: string; name: string; icon: string; color: string; is_epic: number } | null;
  assignee_ids: string[];
  label_ids: string[];
  module_ids: string[];
  /** The parent issue; shown as the issue's epic when `is_epic` is set, in the epic's `color` (see epicColor). */
  parent: { id: string; key: string; title: string; is_epic: number; color: string | null } | null;
  /** Parent is not an epic: the nearest epic up the parent chain (shown dimmed, "via" the parent), else null. */
  inherited_epic?: { id: string; key: string; title: string; color: string | null } | null;
  sub_issues: { total: number; done: number };
  /** Epics only: their own colour; null = derived from the id (see epicColor). */
  color: string | null;
}
export interface IssueDetail extends Issue {
  children: Issue[];
  links: { id: string; kind: 'blocks' | 'relates' | 'duplicates'; direction: 'in' | 'out'; issue: Issue }[];
  attachments: { id: string; filename: string; mime: string; size: number; created_at: string; uploader_id: string }[];
  watching: boolean;
  can_edit: boolean;
}
export interface Comment { item: 'comment'; id: string; issue_id: string; author_id: string | null; body: string; source: string; created_at: string; updated_at: string }
export interface Activity { item: 'activity'; id: string; actor_id: string | null; field: string; old_value: string | null; new_value: string | null; created_at: string }
export interface RunSummary { item: 'run'; id: string; status: RunStatus; mode: string; branch: string | null; pr_url: string | null; summary: string | null; error: string | null; cost_usd: number | null; triggered_by: string | null; created_at: string; finished_at: string | null }
export type TimelineItem = Comment | Activity | RunSummary;
export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export interface ClaudeRun { id: string; issue_id: string; status: RunStatus; mode: 'implement' | 'plan'; branch: string | null; pr_url: string | null; summary: string | null; error: string | null; cost_usd: number | null; num_turns: number | null; created_at: string; started_at: string | null; finished_at: string | null; triggered_by: string | null; events?: { id: number; kind: string; text: string; created_at: string }[] }
export interface Notification { id: string; issue_id: string | null; issue_key: string | null; issue_title: string | null; actor_id: string | null; kind: string; message: string; read_at: string | null; created_at: string }
export interface Page { id: string; project_id: string; parent_id: string | null; title: string; body?: string; owner_id: string; is_private: number; archived: number; created_at: string; updated_at: string; updated_by: string | null }
export type Layout = 'list' | 'board' | 'spreadsheet' | 'calendar' | 'timeline';

/** Filter state shared by views, the filter bar and the /api/issues query string. */
export interface IssueFilters {
  state?: string[];
  category?: string[];
  assignee?: string[];
  label?: string[];
  type?: string[];
  priority?: string[];
  cycle?: string;
  /** Project keys (cross-project screens only). */
  project?: string[];
  /** State names; works across projects (single-project screens use `state` ids). */
  status?: string[];
  /** Label names; works across projects (single-project screens use `label` ids). */
  labelName?: string[];
  /** Epic issue ids (matches their direct children); 'none' = parent is not an epic. */
  epic?: string[];
  /** Story-point values; 'none' = not estimated. */
  points?: string[];
  /** Date filters: a preset ('today', '7d', '30d', '90d', 'this_month', 'last_month'), 'none', or 'YYYY-MM-DD..YYYY-MM-DD'. */
  closed?: string;
  updated?: string;
  parent?: string;
  q?: string;
  groupBy?: 'state' | 'priority' | 'assignee' | 'type' | 'cycle' | 'label' | 'none';
  orderBy?: 'position' | 'updated' | 'created' | 'priority';
  showSubIssues?: boolean;
  /** The epic strip above the issues; while it is on, the epics themselves are not listed as issues. Default on. */
  showEpics?: boolean;
}

// ---------- Fetch ----------
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: any; form?: FormData } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body || opts.form ? 'POST' : 'GET'),
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    credentials: 'same-origin',
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText);
  return data as T;
}

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseYmd = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Resolve a date-filter value into a local-day window [from, to) as ISO timestamps. */
export function resolveDateFilter(v: string | undefined, today = new Date()): { from?: string; to?: string } | null {
  if (!v || v === 'none') return null;
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let from: Date | undefined;
  let to: Date | undefined;
  const rel = /^(\d+)d$/.exec(v);
  if (v === 'today') [from, to] = [t0, addDays(t0, 1)];
  else if (rel) [from, to] = [addDays(t0, 1 - Number(rel[1])), addDays(t0, 1)];
  else if (v === 'this_month') [from, to] = [new Date(t0.getFullYear(), t0.getMonth(), 1), addDays(t0, 1)];
  else if (v === 'last_month') [from, to] = [new Date(t0.getFullYear(), t0.getMonth() - 1, 1), new Date(t0.getFullYear(), t0.getMonth(), 1)];
  else if (v.includes('..')) {
    const [a, b] = v.split('..');
    if (a) from = parseYmd(a);
    if (b) to = addDays(parseYmd(b), 1);
  } else return null;
  return { from: from?.toISOString(), to: to?.toISOString() };
}
export const todayYmd = () => ymd(new Date());

export function issuesQueryString(projectKey: string | undefined, f: IssueFilters, extra: Record<string, string> = {}) {
  const p = new URLSearchParams();
  if (projectKey) p.set('project', projectKey);
  else if (f.project?.length) p.set('project', f.project.join(','));
  for (const k of ['state', 'category', 'assignee', 'label', 'type', 'priority', 'status', 'labelName', 'epic', 'points'] as const) if (f[k]?.length) p.set(k, f[k]!.join(','));
  if (f.cycle) p.set('cycle', f.cycle);
  if (f.closed === 'none') p.set('closed', 'none');
  const closed = resolveDateFilter(f.closed);
  if (closed?.from) p.set('closedFrom', closed.from);
  if (closed?.to) p.set('closedTo', closed.to);
  const updated = resolveDateFilter(f.updated);
  if (updated?.from) p.set('updatedFrom', updated.from);
  if (updated?.to) p.set('updatedTo', updated.to);
  if (f.parent) p.set('parent', f.parent);
  else if (f.showSubIssues === false) p.set('parent', 'none');
  if (f.q) p.set('q', f.q);
  if (f.orderBy) p.set('orderBy', f.orderBy);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: (n, e: any) => e?.status >= 500 && n < 2, refetchOnWindowFocus: true } },
});

// ---------- Queries ----------
export interface AuthConfig { google: boolean; password: boolean; domains: string[] }
export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<{ needsSetup: boolean; user: User | null; auth: AuthConfig }>('/api/auth/status') });
export const useUsers = () => useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/api/users') });
export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/api/projects') });
export const useProject = (key?: string) => useQuery({ queryKey: ['project', key], queryFn: () => api<ProjectDetail>(`/api/projects/${key}`), enabled: !!key });
/** Details for several projects at once (e.g. the sources of an aggregated board), keyed by project key. */
export function useProjectDetails(keys: string[]) {
  const results = useQueries({ queries: keys.map((k) => ({ queryKey: ['project', k], queryFn: () => api<ProjectDetail>(`/api/projects/${k}`) })) });
  const stamp = results.map((r) => r.dataUpdatedAt).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new Map(results.flatMap((r) => (r.data ? [[r.data.key, r.data] as const] : []))), [stamp]);
}
export const useEpics = (key?: string) => useQuery({ queryKey: ['epics', key], queryFn: () => api<Epic[]>(`/api/projects/${key}/epics`), enabled: !!key });
/** Epics of several projects at once, flattened. */
export function useEpicsOf(keys: string[]) {
  const results = useQueries({ queries: keys.map((k) => ({ queryKey: ['epics', k], queryFn: () => api<Epic[]>(`/api/projects/${k}/epics`) })) });
  const stamp = results.map((r) => r.dataUpdatedAt).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => results.flatMap((r) => r.data ?? []), [stamp]);
}
export const useIssues = (projectKey: string | undefined, f: IssueFilters, extra: Record<string, string> = {}, enabled = true) => {
  const qs = issuesQueryString(projectKey, f, extra);
  return useQuery({ queryKey: ['issues', qs], queryFn: () => api<Issue[]>(`/api/issues?${qs}`), enabled });
};
export const useIssue = (key?: string) => useQuery({ queryKey: ['issue', key], queryFn: () => api<IssueDetail>(`/api/issues/${key}`), enabled: !!key });
export const useTimeline = (key?: string) => useQuery({ queryKey: ['timeline', key], queryFn: () => api<TimelineItem[]>(`/api/issues/${key}/timeline`), enabled: !!key });
/** A Forgejo branch, commit or pull request linked to an issue (server: services/forgejo.ts). */
export interface DevLink {
  id: string;
  kind: 'branch' | 'commit' | 'pr';
  repo: string;
  /** Branch name, commit sha or PR number. */
  ref: string;
  title: string;
  url: string | null;
  author_name: string | null;
  author_email: string | null;
  state: 'open' | 'merged' | 'closed' | null;
  head: string | null;
  base: string | null;
  sha: string | null;
  occurred_at: string | null;
  source: 'auto' | 'manual';
  created_at: string;
  updated_at: string;
}
export interface Development {
  configured: boolean;
  default_repo: string | null;
  suggested_branch: string;
  /** The project reviews new pull requests with Claude. */
  review_enabled: boolean;
  /** Whether the viewer has linked their own Claude seat. */
  my_seat: { enabled: boolean; linked: boolean };
  pull_requests: DevLink[];
  branches: DevLink[];
  commits: DevLink[];
}
export interface ForgejoRepo { full_name: string; html_url: string; default_branch: string | null; archived: number }
export interface ForgejoBranch { name: string; sha: string | null; updated_at: string | null; message: string }
export const useDevelopment = (key?: string) => useQuery({ queryKey: ['dev', key], queryFn: () => api<Development>(`/api/issues/${key}/development`), enabled: !!key });
export const useForgejoRepos = (enabled = true) => useQuery({ queryKey: ['forgejo-repos'], queryFn: () => api<ForgejoRepo[]>('/api/forgejo/repos'), enabled, staleTime: 5 * 60_000 });
export const useWorkspace = () => useQuery({ queryKey: ['workspace'], queryFn: () => api<any>('/api/workspace') });
export const useNotificationCount = () => useQuery({ queryKey: ['notifications', 'count'], queryFn: () => api<{ unread: number }>('/api/notifications/count') });

/** Map of user id → user, including inactive users and the Claude bot. */
export function useUserMap() {
  const { data } = useUsers();
  return new Map((data ?? []).map((u) => [u.id, u]));
}

export function useUpdateIssue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, patch }: { key: string; patch: Partial<Record<string, any>> }) => api<Issue>(`/api/issues/${key}`, { method: 'PATCH', body: patch }),
    // Optimistically patch every cached issue list so drag & drop feels instant.
    onMutate: async ({ key, patch }) => {
      await qc.cancelQueries({ queryKey: ['issues'] });
      const snapshots = qc.getQueriesData<Issue[]>({ queryKey: ['issues'] });
      for (const [qk, list] of snapshots) {
        if (!Array.isArray(list)) continue;
        qc.setQueryData(qk, list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
      }
      return { snapshots };
    },
    onError: (_e, _v, ctx) => ctx?.snapshots.forEach(([qk, d]) => qc.setQueryData(qk, d)),
    onSettled: (_d, _e, { key }) => {
      qc.invalidateQueries({ queryKey: ['issues'] });
      qc.invalidateQueries({ queryKey: ['issue', key] });
      qc.invalidateQueries({ queryKey: ['timeline', key] });
    },
  });
}

/** Live updates: the server pushes lightweight events and we invalidate matching queries. */
export function useLiveUpdates(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const es = new EventSource('/api/events');
    let pending = new Set<string>();
    let timer: any = null;
    const flush = () => {
      for (const k of pending) qc.invalidateQueries({ queryKey: JSON.parse(k) });
      pending = new Set();
      timer = null;
    };
    const touch = (...keys: unknown[][]) => {
      for (const k of keys) pending.add(JSON.stringify(k));
      if (!timer) timer = setTimeout(flush, 300);
    };
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      switch (e.type) {
        case 'notification':
          return touch(['notifications']);
        case 'claude.event':
          return touch(['run', e.runId]);
        case 'dev.updated':
          return touch(['dev']);
        case 'claude.run':
          return touch(['run', e.runId], ['runs', e.issueId], ['timeline'], ['issue'], ['claude-runs']);
        case 'project.updated':
        case 'cycle.updated':
          return touch(['project'], ['projects'], ['epics'], ['issues']);
        default:
          return touch(['issues'], ['issue'], ['timeline'], ['home'], ['projects'], ['epics']);
      }
    };
    return () => {
      es.close();
      if (timer) clearTimeout(timer);
    };
  }, [enabled, qc]);
}
