import type { ReactNode } from 'react';
import { CircleDashed, RefreshCcw, Tag, Users } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useProject, type Issue, type IssueFilters, type ProjectDetail, type User } from '../../api';
import { Avatar, PRIORITIES, PRIORITY_LABEL, PriorityIcon, StateIcon, TypeIcon } from '../../ui';
import type { IssueDefaults } from '../CreateIssueModal';

/** Which properties cards/rows show (the Plane "display properties" toggles). */
export interface DisplayProps {
  key: boolean;
  type: boolean;
  priority: boolean;
  assignee: boolean;
  labels: boolean;
  /** The epic an issue belongs to (list rows). */
  epic: boolean;
  estimate: boolean;
  due: boolean;
  cycle: boolean;
  subIssues: boolean;
}
export const DEFAULT_DISPLAY: DisplayProps = { key: true, type: true, priority: true, assignee: true, labels: true, epic: true, estimate: true, due: true, cycle: false, subIssues: true };
export const DISPLAY_LABELS: Record<keyof DisplayProps, string> = { key: 'ID', type: 'Type', priority: 'Priority', assignee: 'Assignee', labels: 'Labels', epic: 'Epic', estimate: 'Story points', due: 'Due date', cycle: 'Sprint', subIssues: 'Sub-issues' };

export type GroupBy = NonNullable<IssueFilters['groupBy']>;

/** Props every layout receives from IssuesExplorer. */
export interface LayoutProps {
  issues: Issue[];
  projectKey?: string;
  project?: ProjectDetail;
  filters: IssueFilters;
  display: DisplayProps;
  createDefaults?: IssueDefaults;
  openPeek: (key: string) => void;
  users: User[];
  /** Aggregated board: details of the source projects, keyed by project key. */
  sources?: Map<string, ProjectDetail>;
  /** The screen's storage key; layouts use it to remember per-screen UI state such as folded list groups. */
  storageKey?: string;
}

export interface Group {
  id: string;
  label: string;
  icon?: ReactNode;
  issues: Issue[];
  /** Patch applied when an issue is dropped into this group (null → not droppable). */
  patchFor: ((issue: Issue, fromGroupId?: string) => Record<string, any>) | null;
  /** Values prefilled when creating an issue inside this group. */
  createValues: Record<string, any>;
  color?: string;
}

const byPosition = (a: Issue, b: Issue) => a.position - b.position || b.number - a.number;

const CATEGORY_ORDER = ['backlog', 'unstarted', 'started', 'completed', 'cancelled'];

/**
 * Split issues into groups. With a project, every option is a group (so empty board columns show).
 * With `sources` (an aggregated board), state columns are the union of the source projects' states by name.
 */
export function groupIssues(issues: Issue[], groupBy: GroupBy, project: ProjectDetail | undefined, users: User[], manualOrder: boolean, sources?: Map<string, ProjectDetail>): Group[] {
  const sort = (list: Issue[]) => (manualOrder ? [...list].sort(byPosition) : list);
  const userMap = new Map(users.map((u) => [u.id, u]));
  switch (groupBy) {
    case 'none':
      return [{ id: 'all', label: 'All issues', issues: sort(issues), patchFor: () => ({}), createValues: {} }];
    case 'priority':
      return PRIORITIES.map((p) => ({
        id: p,
        label: PRIORITY_LABEL[p],
        icon: <PriorityIcon priority={p} />,
        issues: sort(issues.filter((i) => i.priority === p)),
        patchFor: () => ({ priority: p }),
        createValues: { priority: p },
      }));
    case 'assignee': {
      const ids = new Set<string>();
      issues.forEach((i) => i.assignee_ids.forEach((a) => ids.add(a)));
      project?.members.forEach((m) => ids.add(m.id));
      const groups: Group[] = [...ids]
        .map((id) => userMap.get(id))
        .filter((u): u is User => !!u)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((u) => ({
          id: u.id,
          label: u.name,
          icon: <Avatar user={u} size={18} />,
          issues: sort(issues.filter((i) => i.assignee_ids.includes(u.id))),
          patchFor: (issue: Issue, from?: string) => ({ assignee_ids: [...new Set([...issue.assignee_ids.filter((a) => a !== from), u.id])] }),
          createValues: { assignee_ids: [u.id] },
        }));
      groups.push({ id: 'none', label: 'Unassigned', icon: <Users className="size-4 text-zinc-400" />, issues: sort(issues.filter((i) => !i.assignee_ids.length)), patchFor: () => ({ assignee_ids: [] }), createValues: {} });
      return groups;
    }
    case 'label': {
      const labels = project?.labels ?? [];
      const groups: Group[] = labels.map((l) => ({
        id: l.id,
        label: l.name,
        icon: <span className="size-2.5 rounded-full" style={{ background: l.color }} />,
        issues: sort(issues.filter((i) => i.label_ids.includes(l.id))),
        patchFor: (issue: Issue, from?: string) => ({ label_ids: [...new Set([...issue.label_ids.filter((x) => x !== from), l.id])] }),
        createValues: { label_ids: [l.id] },
      }));
      groups.push({ id: 'none', label: 'No labels', icon: <Tag className="size-4 text-zinc-400" />, issues: sort(issues.filter((i) => !i.label_ids.length)), patchFor: () => ({ label_ids: [] }), createValues: {} });
      return project ? groups : groups.filter((g) => g.issues.length);
    }
    case 'type': {
      if (!project) return byKey(issues, (i) => i.type?.name ?? 'No type', (i) => <TypeIcon type={i.type} />, sort);
      return [
        ...project.types.map((t) => ({ id: t.id, label: t.name, icon: <TypeIcon type={t} />, issues: sort(issues.filter((i) => i.type_id === t.id)), patchFor: () => ({ type_id: t.id }), createValues: { type_id: t.id } })),
        { id: 'none', label: 'No type', issues: sort(issues.filter((i) => !i.type_id)), patchFor: () => ({ type_id: null }), createValues: {} },
      ];
    }
    case 'cycle': {
      if (!project) return byKey(issues, (i) => (i.cycle_id ? 'In a sprint' : 'No sprint'), () => <RefreshCcw className="size-4 text-zinc-400" />, sort);
      const cycles = project.cycles.filter((c) => c.status !== 'completed' || issues.some((i) => i.cycle_id === c.id));
      return [
        ...cycles.map((c) => ({ id: c.id, label: c.name + (c.status === 'active' ? ' (active)' : ''), icon: <RefreshCcw className="size-4 text-zinc-400" />, issues: sort(issues.filter((i) => i.cycle_id === c.id)), patchFor: () => ({ cycle_id: c.id }), createValues: { cycle_id: c.id } })),
        { id: 'none', label: 'No sprint', icon: <CircleDashed className="size-4 text-zinc-400" />, issues: sort(issues.filter((i) => !i.cycle_id)), patchFor: () => ({ cycle_id: null }), createValues: { cycle_id: null } },
      ];
    }
    case 'state':
    default: {
      if (!project && sources?.size) {
        // Aggregated board: one column per state name; dropping maps to the same-named state in the issue's project.
        // The first source project that defines a name fixes its column position, so the board keeps that project's
        // workflow order; taking the lowest position across projects could put e.g. PENDING before IN REVIEW.
        const cols = new Map<string, { name: string; color: string; category: string; rank: number }>();
        const add = (s: { name: string; color: string; category: string }, position: number) => {
          if (cols.has(s.name)) return;
          cols.set(s.name, { name: s.name, color: s.color, category: s.category, rank: CATEGORY_ORDER.indexOf(s.category) * 1000 + position });
        };
        for (const p of sources.values()) p.states.forEach((s) => add(s, s.position));
        issues.forEach((i) => cols.has(i.state.name) || add(i.state, 999));
        return [...cols.values()]
          .sort((a, b) => a.rank - b.rank)
          .map((c) => ({
            id: c.name,
            label: c.name,
            color: c.color,
            icon: <StateIcon category={c.category as any} color={c.color} />,
            issues: sort(issues.filter((i) => i.state.name === c.name)),
            patchFor: (issue: Issue) => {
              const target = sources.get(issue.project_key)?.states.find((s) => s.name === c.name);
              return target ? { state_id: target.id } : {};
            },
            createValues: {},
          }));
      }
      if (!project) {
        // Cross-project: states differ per project, so group by state name (not droppable).
        const order = CATEGORY_ORDER;
        const groups = byKey(
          [...issues].sort((a, b) => order.indexOf(a.state.category) - order.indexOf(b.state.category)),
          (i) => i.state.name,
          (i) => <StateIcon category={i.state.category} color={i.state.color} />,
          sort,
        );
        return groups;
      }
      return [...project.states]
        .sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || a.position - b.position)
        .map((s) => ({ id: s.id, label: s.name, color: s.color, icon: <StateIcon category={s.category} color={s.color} />, issues: sort(issues.filter((i) => i.state_id === s.id)), patchFor: () => ({ state_id: s.id }), createValues: { state_id: s.id } }));
    }
  }
}

function byKey(issues: Issue[], key: (i: Issue) => string, icon: (i: Issue) => ReactNode, sort: (l: Issue[]) => Issue[]): Group[] {
  const m = new Map<string, Issue[]>();
  for (const i of issues) m.set(key(i), [...(m.get(key(i)) ?? []), i]);
  return [...m.entries()].map(([k, list]) => ({ id: k, label: k, icon: icon(list[0]), issues: sort(list), patchFor: null, createValues: {} }));
}

/** Project metadata for an issue: the explorer's project when single-project, otherwise fetched per issue project (cached). */
export function useIssueProject(issue: Issue, project?: ProjectDetail) {
  const { data } = useProject(project ? undefined : issue.project_key);
  return project ?? data;
}

export const canEditProject = (p?: ProjectDetail) => !!p && !!p.my_role && p.my_role !== 'viewer';

export function usePeek() {
  const [params, setParams] = useSearchParams();
  return (key: string) => {
    const next = new URLSearchParams(params);
    next.set('peek', key);
    setParams(next);
  };
}

/** Midpoint position for inserting between two neighbours in a manually ordered list. */
export function midpoint(before?: Issue, after?: Issue): number {
  if (before && after) return (before.position + after.position) / 2;
  if (before) return before.position + 1;
  if (after) return after.position - 1;
  return 0;
}

// ---------- Date helpers (YYYY-MM-DD, UTC) ----------
export const todayStr = () => new Date().toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
export const diffDays = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400_000);
