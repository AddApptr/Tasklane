import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, PointerSensor, closestCorners, pointerWithin, rectIntersection, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy, type SortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Kanban,
  Zap,
  List,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCcw,
  Search,
  Trash2,
  CheckCircle2,
  Combine,
  History,
} from 'lucide-react';
import { api, useEpics, useIssues, useMe, useProject, useProjectDetails, useProjects, useUpdateIssue, useUserMap, useUsers, type Cycle, type Epic, type Issue, type IssueFilters, type Project, type ProjectDetail } from '../api';
import {
  Avatar,
  Button,
  Empty,
  Field,
  Input,
  MenuItem,
  Modal,
  Popover,
  ProgressBar,
  SelectMenu,
  Spinner,
  StateIcon,
  Textarea,
  Toggle,
  TypeIcon,
  cx,
  ColorPicker,
  epicColor,
  fmtDate,
  timeAgo,
  toast,
  toastError,
} from '../ui';
import { IssuesExplorer, LayoutSwitch, SourceLegend, countBy, useExplorerLayout, type Layout } from './IssuesExplorer';
import { ProjectIcon, ProjectIconStack } from '../components/appearance';
import { DEFAULT_DISPLAY, addDays, canEditProject, diffDays, todayStr, usePeek, type DisplayProps } from '../components/layouts/shared';
import { DisplayMenu, FilterChips, FiltersMenu } from '../components/layouts/FilterBar';
import { EpicStrip } from '../components/layouts/EpicStrip';
import { BulkBar, IssueRow } from '../components/layouts/ListLayout';
import { openCreateIssue } from '../components/CreateIssueModal';

// ---------- Shared chrome ----------
function Crumbs({ project, children }: { project?: ProjectDetail; children?: ReactNode }) {
  const sources = useSourceProjects(project);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {project && (
        <>
          {/* A combined board shows the icons of the boards it combines, overlapping like chips. */}
          {sources?.length ? <ProjectIconStack projects={sources} size={20} /> : <ProjectIcon project={project} size={20} />}
          <span className="truncate text-zinc-500">{project.name}</span>
          {/* Aggregated boards say so: they hold no issues of their own, they show those of other projects. */}
          {project.source_project_ids && (
            <span className="flex shrink-0 items-center gap-1 rounded-full border border-zinc-200 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-700" title="Combined board: shows the issues of several projects">
              <Combine className="size-3" /> Combined
            </span>
          )}
          <span className="text-zinc-300 dark:text-zinc-600">/</span>
        </>
      )}
      <span className="truncate">{children}</span>
    </span>
  );
}

function PageHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 text-[14px] font-medium dark:border-zinc-800">
      {children}
      <div className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">{actions}</div>
    </header>
  );
}

const isClosed = (i: Issue) => i.state.category === 'completed' || i.state.category === 'cancelled';
const pts = (list: Issue[]) => list.reduce((a, i) => a + (i.estimate ?? 0), 0);

/** Source projects of an aggregated board (visible ones, in configured order), or null for a normal project. */
function useSourceProjects(project?: Project): Project[] | null {
  const { data: projects = [] } = useProjects();
  if (!project?.source_project_ids) return null;
  return project.source_project_ids.map((id) => projects.find((p) => p.id === id)).filter((p): p is Project => !!p);
}

// ---------- Issues ----------
/** Layout switcher tooltips on a project's Issues page: its List is the sprints & backlog view. */
const ISSUES_LAYOUT_TITLES: Partial<Record<Layout, string>> = { list: 'Backlog' };
const BOARD_LAYOUT_TITLES: Partial<Record<Layout, string>> = { list: 'Backlog', board: 'Sprint board' };

/**
 * A project's Issues page. Its List layout is the planning view (active sprint, planned sprints, backlog); the other
 * layouts are the issues explorer's. On a combined board, Board is the sprint board (the projects' active sprints).
 */
export function ProjectIssuesPage() {
  const { key } = useParams();
  const { data: project, isLoading } = useProject(key);
  const sources = useSourceProjects(project);
  const [layout, setLayout] = useExplorerLayout(sources ? `board-issues:${key}` : `project:${key}`);
  if (isLoading) return <div className="flex justify-center py-16"><Spinner className="size-5" /></div>;
  const titles = sources ? BOARD_LAYOUT_TITLES : ISSUES_LAYOUT_TITLES;
  if (project && layout === 'list') {
    const switcher = <LayoutSwitch layout={layout} onChange={setLayout} titles={titles} />;
    return sources ? <AggregateBacklog key={key} project={project} sources={sources} switcher={switcher} /> : <SprintsPage key={key} switcher={switcher} />;
  }
  if (project && sources) return <AggregateIssues key={key} project={project} sources={sources} sprintBoard={layout === 'board'} />;
  return <IssuesExplorer key={key} projectKey={key} storageKey={`project:${key}`} layoutTitles={titles} title={<Crumbs project={project}>Issues</Crumbs>} />;
}

type SprintMode = 'board' | 'plan';

function SprintModeTabs({ mode, onChange, boardDisabled }: { mode: SprintMode; onChange: (m: SprintMode) => void; boardDisabled?: boolean }) {
  const tabs: { id: SprintMode; label: string; icon: ReactNode }[] = [
    { id: 'board', label: 'Board', icon: <Kanban className="size-3.5" /> },
    { id: 'plan', label: 'Backlog', icon: <List className="size-3.5" /> },
  ];
  return (
    <div className="flex rounded-md bg-zinc-100 p-0.5 text-xs font-normal dark:bg-zinc-800">
      {tabs.map((t) => {
        const disabled = t.id === 'board' && boardDisabled;
        return (
          <button key={t.id} disabled={disabled} title={disabled ? 'No active sprint' : undefined} onClick={() => onChange(t.id)} className={cx('flex items-center gap-1 rounded px-2 py-1 disabled:opacity-40', mode === t.id && !disabled && 'bg-white shadow-sm dark:bg-zinc-700')}>
            {t.icon} {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** Searchable menu of a project's completed sprints, newest first; picking one opens its sprint page. */
function PreviousSprintsMenu({ project }: { project: ProjectDetail }) {
  const nav = useNavigate();
  const done = project.cycles
    .filter((c) => c.status === 'completed')
    .sort((a, b) => (b.end_date ?? '').localeCompare(a.end_date ?? ''));
  if (!done.length) return null;
  return (
    <Popover width={300} trigger={({ toggle }) => (
      <Button size="sm" variant="ghost" onClick={toggle} title="Previous sprints">
        <History className="size-3.5" /> <span className="hidden md:inline">Previous sprints</span>
      </Button>
    )}>
      {(close) => (
        <SelectMenu
          options={done.map((c) => ({ value: c.id, label: c.name, hint: c.end_date ? fmtDate(c.end_date) : undefined }))}
          value={null}
          onChange={(id: string) => {
            close();
            nav(`/p/${project.key}/cycles/${id}`);
          }}
          placeholder="Find a sprint…"
        />
      )}
    </Popover>
  );
}

function daysLeftLabel(cycle: Cycle) {
  if (!cycle.end_date) return null;
  const d = diffDays(todayStr(), cycle.end_date);
  return d >= 0 ? `${d} day${d === 1 ? '' : 's'} left` : `${-d} day${d === -1 ? '' : 's'} over`;
}

/**
 * Aggregated board's Issues page outside the backlog: the issues of every source project. Its Board layout is the
 * sprint board, the active sprints of every source project on one board.
 */
function AggregateIssues({ project, sources, sprintBoard }: { project: ProjectDetail; sources: Project[]; sprintBoard: boolean }) {
  const details = useProjectDetails(sources.map((p) => p.key));
  const loaded = sources.every((p) => details.has(p.key));
  const activeOf = (p: Project) => details.get(p.key)?.cycles.find((c) => c.status === 'active');
  const running = sources.filter((p) => activeOf(p));
  const idle = sources.filter((p) => !activeOf(p));
  return (
    <IssuesExplorer
      storageKey={`board-issues:${project.key}`}
      sources={sources}
      baseFilters={sprintBoard ? { cycle: 'active' } : undefined}
      background={project.background}
      layoutTitles={BOARD_LAYOUT_TITLES}
      title={<Crumbs project={project}>{sprintBoard ? 'Sprint board' : 'Issues'}</Crumbs>}
      banner={sprintBoard && loaded && idle.length > 0 ? <SprintCoverageAlert running={running} idle={idle} activeOf={activeOf} /> : undefined}
      headerExtra={
        sprintBoard && (
        <div className="hidden items-center gap-2 text-xs font-normal text-zinc-500 lg:flex">
          {sources.map((p) => {
            const active = activeOf(p);
            return (
              <Link key={p.id} to={`/p/${p.key}/cycles`} className="flex items-center gap-1.5 rounded px-1 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800" title={`Plan ${p.name}`}>
                <RefreshCcw className="size-3 shrink-0" style={{ color: p.color }} />
                {active ? (
                  // Sprint name on the first line, days left underneath; the pair stays centred in the 56 px header.
                  <span className="flex flex-col leading-tight">
                    <span className="whitespace-nowrap text-zinc-700 dark:text-zinc-300">{active.name}</span>
                    {daysLeftLabel(active) && <span className="whitespace-nowrap text-[11px]">{daysLeftLabel(active)}</span>}
                  </span>
                ) : (
                  <span className="italic">{p.key}: no active sprint</span>
                )}
              </Link>
            );
          })}
        </div>
        )
      }
    />
  );
}

const names = (ps: Project[]) => (ps.length < 2 ? ps.map((p) => p.name).join('') : `${ps.slice(0, -1).map((p) => p.name).join(', ')} and ${ps[ps.length - 1].name}`);

/** Jira-style banner when only some (or none) of an aggregated board's projects have a running sprint. */
function SprintCoverageAlert({ running, idle, activeOf }: { running: Project[]; idle: Project[]; activeOf: (p: Project) => Cycle | undefined }) {
  const none = running.length === 0;
  return (
    <div
      role="status"
      className={cx(
        'mx-4 mt-3 flex flex-wrap items-start gap-3 rounded-lg border px-3 py-2.5 text-[13px]',
        none ? 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300' : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100',
      )}
    >
      <AlertTriangle className={cx('mt-0.5 size-4 shrink-0', none ? 'text-zinc-400' : 'text-amber-500')} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="font-medium">
          {none ? 'No sprint is running on this board' : `Showing ${running.length === 1 ? 'one active sprint' : `${running.length} active sprints`} — ${names(idle)} ${idle.length === 1 ? "hasn't" : "haven't"} started one yet`}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs opacity-90">
          {running.map((p) => {
            const c = activeOf(p)!;
            return (
              <span key={p.id} className="inline-flex items-center gap-1.5">
                <ProjectIcon project={p} size={14} />
                <span className="font-medium">{p.key}</span> {c.name}
                {daysLeftLabel(c) && <span className="opacity-70">· {daysLeftLabel(c)}</span>}
              </span>
            );
          })}
          {idle.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1.5 opacity-80">
              <ProjectIcon project={p} size={14} />
              <span className="font-medium">{p.key}</span> no active sprint ·
              <Link to={`/p/${p.key}/cycles`} className="font-medium underline underline-offset-2 hover:opacity-100">
                {p.my_role === 'admin' || p.my_role === 'member' ? 'Plan & start' : 'View backlog'}
              </Link>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Aggregated board's backlog: the source projects' active sprints as one section, their planned sprints, and one
 * combined backlog, planned together. Issues drag between the backlog and their own project's sprints (a sprint belongs
 * to one project; dropped on "Active sprints", each issue joins its project's active one); a ticked selection moves together.
 */
export function AggregateBacklogPage() {
  // The backlog is the List layout of the Issues page now; old links land there.
  const { key } = useParams();
  const { data: project } = useProject(key);
  if (!project) return <div className="p-8"><Spinner /></div>;
  return <Navigate to={project.source_project_ids ? `/p/${key}/issues?layout=list` : `/p/${key}/cycles`} replace />;
}

function AggregateBacklog({ project, sources, switcher }: { project: ProjectDetail; sources: Project[]; switcher: ReactNode }) {
  const keys = sources.map((p) => p.key);
  const details = useProjectDetails(keys);
  const [q, setQ] = useState('');
  const [needle, setNeedle] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setNeedle(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const [hidden, setHidden] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`tl-agg-backlog-hidden:${project.key}`) ?? '[]');
    } catch {
      return [];
    }
  });
  const toggleSource = (k: string) => {
    const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k];
    setHidden(next);
    try {
      localStorage.setItem(`tl-agg-backlog-hidden:${project.key}`, JSON.stringify(next));
    } catch {}
  };
  const { data: all = [], isLoading } = useIssues(undefined, { q: needle || undefined }, { project: keys.join(','), limit: '5000' }, keys.length > 0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastClicked = useRef<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const qc = useQueryClient();
  const update = useUpdateIssue();
  // No Display menu here: the rows show the Issues list's default properties.
  const display: DisplayProps = PLAN_DISPLAY;

  const shownSources = sources.filter((p) => !hidden.includes(p.key));
  // Epics are not planned as tickets; each row shows its epic as a chip instead.
  const issues = all.filter((i) => !i.type?.is_epic && !hidden.includes(i.project_key));
  const byCycle = useMemo(() => {
    const m = new Map<string, Issue[]>();
    for (const i of issues) m.set(i.cycle_id ?? 'none', [...(m.get(i.cycle_id ?? 'none') ?? []), i]);
    for (const list of m.values()) list.sort((a, b) => a.position - b.position || b.number - a.number);
    return m;
  }, [issues]);
  const backlog = (byCycle.get('none') ?? []).filter((i) => !isClosed(i));
  // The projects' active sprints are planned as one section; each issue in it stays in its own project's sprint.
  const activeSprints = shownSources.flatMap((p) => {
    const d = details.get(p.key);
    const c = d?.cycles.find((x) => x.status === 'active');
    return d && c ? [{ project: d, cycle: c }] : [];
  });
  const activeOf = (i: Issue) => activeSprints.find((s) => s.project.key === i.project_key)?.cycle;
  const activeIssues = activeSprints
    .flatMap((s) => byCycle.get(s.cycle.id) ?? [])
    .sort((a, b) => a.position - b.position || a.project_key.localeCompare(b.project_key) || b.number - a.number);
  const sprintSections = shownSources.flatMap((p) => {
    const d = details.get(p.key);
    return d ? d.cycles.filter((c) => c.status === 'planned').map((c) => ({ project: d, cycle: c })) : [];
  });
  const sections = (activeSprints.length ? [activeIssues] : []).concat(sprintSections.map((s) => byCycle.get(s.cycle.id) ?? []), [backlog]);
  const picked = sections.flat().filter((i) => selected.has(i.id));
  const pickedIds = new Set(picked.map((i) => i.id));
  const editable = [...details.values()].some(canEditProject);

  const toggleSelect = (issue: Issue, shift: boolean) => {
    const anchor = lastClicked.current;
    lastClicked.current = issue.id;
    const list = sections.find((l) => l.some((i) => i.id === issue.id)) ?? [];
    const a = shift && anchor ? list.findIndex((i) => i.id === anchor) : -1;
    const b = list.findIndex((i) => i.id === issue.id);
    const next = new Set(pickedIds);
    if (a >= 0 && b >= 0) for (const i of list.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(i.id);
    else next.has(issue.id) ? next.delete(issue.id) : next.add(issue.id);
    setSelected(next);
  };
  const selectAll = (list: Issue[], on: boolean) => {
    const next = new Set(pickedIds);
    for (const i of list) if (canEditProject(details.get(i.project_key))) on ? next.add(i.id) : next.delete(i.id);
    setSelected(next);
  };

  const onEnd = async (e: DragEndEvent) => {
    const issue = issues.find((i) => i.id === e.active.id);
    const lists: PlanList[] = [
      ...(activeSprints.length ? [{ cycleId: ACTIVE_SPRINTS, issues: activeIssues, cycleOf: (i: Issue) => activeOf(i)?.id ?? null }] : []),
      ...sprintSections.map((s): PlanList => ({ cycleId: s.cycle.id, issues: byCycle.get(s.cycle.id) ?? [] })),
      { cycleId: null, issues: backlog },
    ];
    const target = planTarget(e, lists);
    if (!issue || !target) return;
    const { cycleId } = target.list;
    const moving = pickedIds.has(issue.id) ? picked : [issue];
    if (cycleId === ACTIVE_SPRINTS) {
      // Each issue joins its own project's active sprint; a project without one has nowhere to put it.
      const ok = moving.filter((i) => activeOf(i));
      if (ok.length < moving.length) toast(`${moving.length - ok.length} issue(s) left out: their project has no active sprint`);
      if (!ok.length) return;
      await applyPlanDrop({ moving: ok, target, activeId: issue.id, manual: true, update, qc, label: 'the active sprints' });
      return;
    }
    const owner = cycleId ? sprintSections.find((s) => s.cycle.id === cycleId) : undefined;
    // A sprint belongs to one project: only that project's issues can join it.
    const ok = owner ? moving.filter((i) => i.project_key === owner.project.key) : moving;
    const leaving = moving.filter((i) => i.cycle_id !== cycleId);
    if (owner && ok.length < moving.length && leaving.length) toast(`${moving.length - ok.length} issue(s) left out: ${owner.cycle.name} is a ${owner.project.key} sprint`);
    if (!ok.length) return;
    await applyPlanDrop({ moving: ok, target, activeId: issue.id, manual: true, update, qc, label: owner ? owner.cycle.name : 'the backlog' });
  };

  const rowOpts = { display, filtered: !!needle, selected: pickedIds, onSelect: editable ? toggleSelect : undefined, onSelectAll: selectAll, manual: true };
  const rowProject = (i: Issue) => details.get(i.project_key);
  const counts = countBy(backlog.map((i) => i.project_key));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          <>
            <div className="relative hidden md:block">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="h-7 w-40 rounded-md border border-zinc-200 bg-transparent pl-7 pr-2 text-xs font-normal outline-none focus:border-brand-500 dark:border-zinc-700" />
            </div>
            {switcher}
          </>
        }
      >
        <Crumbs project={project}>Issues</Crumbs>
        <SourceLegend sources={sources} counts={counts} hidden={hidden} onToggle={toggleSource} countLabel="in backlog" />
      </PageHeader>
      <div className="flex-1 overflow-auto scrollbar-thin">
        {isLoading ? (
          <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={planCollision} onDragEnd={onEnd}>
            <div className={cx('w-full', picked.length > 0 && 'pb-24')}>
              {activeSprints.length > 0 && (
                <SprintSection
                  project={project}
                  cycle={null}
                  sprints={activeSprints}
                  issues={activeIssues}
                  edit={activeSprints.some((s) => canEditProject(s.project))}
                  {...rowOpts}
                  rowProject={rowProject}
                  badge={<ProjectIconStack projects={activeSprints.map((s) => s.project)} size={16} />}
                  foldKey={project.key}
                />
              )}
              {sprintSections.map(({ project: p, cycle: c }) => (
                <SprintSection
                  key={c.id}
                  project={p}
                  cycle={c}
                  issues={byCycle.get(c.id) ?? []}
                  edit={canEditProject(p)}
                  {...rowOpts}
                  badge={<span className="flex shrink-0 items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"><ProjectIcon project={p} size={12} />{p.key}</span>}
                  foldKey={project.key}
                />
              ))}
              {!activeSprints.length && !sprintSections.length && details.size === shownSources.length && (
                <div className="border-b border-zinc-100 px-4 py-4 text-center text-xs text-zinc-400 dark:border-zinc-800/70">None of these projects has an open sprint. Create one in a project's own Sprints page.</div>
              )}
              <SprintSection project={project} cycle={null} issues={backlog} edit={editable} {...rowOpts} rowProject={rowProject} foldKey={project.key} />
            </div>
          </DndContext>
        )}
      </div>
      {picked.length > 0 && <BulkBar ids={picked.map((i) => i.id)} onClear={() => setSelected(new Set())} />}
    </div>
  );
}

// ---------- Planning drag & drop (Sprints & backlog, combined backlog) ----------
/** One section of a planning view: a sprint, or the backlog (`cycleId` null), with its rows in on-screen order. */
type PlanList = { cycleId: string | null; issues: Issue[]; cycleOf?: (i: Issue) => string | null };
/** Section id of the combined backlog's "Active sprints": several projects' sprints, so each issue's sprint comes from `cycleOf`. */
const ACTIVE_SPRINTS = 'active-sprints';
type PlanTarget = { list: PlanList; overRow: string | null };

/** The row under the pointer wins over the section it sits in (a drop on a row places the issues there). */
const planCollision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  const rows = within.filter((c) => !String(c.id).startsWith('cycle:'));
  if (rows.length) return rows;
  if (within.length) return within;
  const overlapping = rectIntersection(args);
  return overlapping.length ? overlapping : closestCorners(args);
};

/** Where a drop lands: on a row (that row's section) or on a section itself (its header or empty area). */
function planTarget(e: DragEndEvent, lists: PlanList[]): PlanTarget | null {
  if (!e.over) return null;
  const id = String(e.over.id);
  if (id.startsWith('cycle:')) {
    const list = lists.find((l) => (l.cycleId ?? 'none') === id.slice('cycle:'.length));
    return list ? { list, overRow: null } : null;
  }
  const list = lists.find((l) => l.issues.some((i) => i.id === id));
  return list ? { list, overRow: id } : null;
}

/**
 * New positions after dropping `moving` (in on-screen order) on the row `overRow` of `list`: before that row, or after
 * it when dragging downwards within the same section. Positions are spread between the two neighbours; when they leave
 * no room (equal positions), the whole section is renumbered. Returns only the issues whose position changes.
 */
function planPositions(list: Issue[], moving: Issue[], overRow: string, activeId: string): Map<string, number> {
  const out = new Map<string, number>();
  const movingIds = new Set(moving.map((i) => i.id));
  if (movingIds.has(overRow)) return out; // dropped on one of the moved rows itself
  const rest = list.filter((i) => !movingIds.has(i.id));
  const overIdx = rest.findIndex((i) => i.id === overRow);
  if (overIdx < 0) return out;
  const origIdx = list.findIndex((i) => i.id === activeId);
  const overOrig = list.findIndex((i) => i.id === overRow);
  const idx = origIdx >= 0 && origIdx < overOrig ? overIdx + 1 : overIdx;
  const before = rest[idx - 1];
  const after = rest[idx];
  const lo = before ? before.position : after.position - moving.length - 1;
  const hi = after ? after.position : lo + moving.length + 1;
  // Strictly between the neighbours sorts right; equal neighbours (ties sort by number) leave no room.
  if (hi > lo) {
    moving.forEach((i, k) => {
      const p = lo + ((hi - lo) * (k + 1)) / (moving.length + 1);
      if (p !== i.position) out.set(i.id, p);
    });
    return out;
  }
  const ordered = [...rest.slice(0, idx), ...moving, ...rest.slice(idx)];
  ordered.forEach((i, k) => {
    if (i.position !== k) out.set(i.id, k);
  });
  return out;
}

/** Apply a planning-view drop: the sprint change (if any) and, dropped on a row in manual order, the new positions. */
async function applyPlanDrop({ moving, target, activeId, manual, update, qc, label }: { moving: Issue[]; target: PlanTarget; activeId: string; manual: boolean; update: ReturnType<typeof useUpdateIssue>; qc: ReturnType<typeof useQueryClient>; label: string }) {
  const { cycleId, issues: list, cycleOf } = target.list;
  const dest = (i: Issue) => (cycleOf ? cycleOf(i) : cycleId);
  const positions = manual && target.overRow ? planPositions(list, moving, target.overRow, activeId) : new Map<string, number>();
  const leaving = moving.filter((i) => i.cycle_id !== dest(i));
  // No new order: the old one-request bulk move into the sprint (or backlog), one request per destination sprint.
  if (!positions.size) {
    if (!leaving.length) return;
    if (leaving.length === 1) return update.mutate({ key: leaving[0].key, patch: { cycle_id: dest(leaving[0]) } }, { onError: toastError });
    const groups = new Map<string | null, Issue[]>();
    for (const i of leaving) groups.set(dest(i), [...(groups.get(dest(i)) ?? []), i]);
    try {
      for (const [to, group] of groups) await api('/api/issues/bulk', { body: { ids: group.map((i) => i.id), patch: { cycle_id: to } } });
      toast(`Moved ${leaving.length} issues to ${label}`);
    } catch (err) {
      toastError(err);
    }
    qc.invalidateQueries({ queryKey: ['issues'] });
    return;
  }
  const byId = new Map([...list, ...moving].map((i) => [i.id, i]));
  const patches = [...new Set([...leaving.map((i) => i.id), ...positions.keys()])].map((id) => {
    const i = byId.get(id)!;
    const patch: Record<string, any> = {};
    if (i.cycle_id !== dest(i)) patch.cycle_id = dest(i);
    if (positions.has(id)) patch.position = positions.get(id);
    return { issue: i, patch };
  });
  if (patches.length === 1) return update.mutate({ key: patches[0].issue.key, patch: patches[0].patch }, { onError: toastError });
  const results = await Promise.allSettled(patches.map((p) => update.mutateAsync({ key: p.issue.key, patch: p.patch })));
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) toastError(`${failed} of ${patches.length} issues could not be moved`);
  else if (leaving.length > 1) toast(`Moved ${leaving.length} issues to ${label}`);
}

/** Sorted by anything but manual order, the other rows do not make room while dragging: a drop will not reorder. */
const noShift: SortingStrategy = () => null;

// ---------- Sprints (cycles + backlog) ----------
/** Planning view: what a row can show, and what it shows until the user changes it (the layout it always had). */
const PLAN_PROPERTIES: (keyof DisplayProps)[] = ['key', 'type', 'priority', 'assignee', 'labels', 'epic', 'estimate', 'due'];
// Same properties as the Issues list by default, so a row looks the same on both pages (the sections are the sprints).
const PLAN_DISPLAY: DisplayProps = { ...DEFAULT_DISPLAY, cycle: false, subIssues: false };
/** Version of the view remembered in localStorage (tl-sprints-view:<key>); see the planning view. */
const PLAN_VIEW_VERSION = 2;
/** The sections are the sprints, so "Sprint" is not offered as a filter. */
const PLAN_LOCKED: (keyof IssueFilters)[] = ['cycle'];
const VIEW_ONLY_KEYS = ['groupBy', 'orderBy', 'showSubIssues', 'showEpics'];
const hasActiveFilters = (f: IssueFilters) => Object.entries(f).some(([k, v]) => !VIEW_ONLY_KEYS.includes(k) && v !== undefined && !(Array.isArray(v) && !v.length));
export function CyclesPage() {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const sources = useSourceProjects(project);
  if (!project) return <div className="p-8"><Spinner /></div>;
  // A combined board's sprint board is the Board layout of its Issues page.
  if (sources) return <Navigate to={`/p/${key}/issues?layout=board`} replace />;
  return <SprintsPage key={key} />;
}

/**
 * A project's sprints: the active sprint's board, or the planning view (sprints & backlog). With `switcher` it is the
 * List layout of the Issues page: always the planning view, titled Issues, with the Issues page's layout switcher.
 */
function SprintsPage({ switcher }: { switcher?: ReactNode }) {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const [storedMode, setModeState] = useState<SprintMode>(() => {
    try {
      return (localStorage.getItem(`tl-sprints-mode:${key}`) as SprintMode) || 'board';
    } catch {
      return 'board';
    }
  });
  const mode: SprintMode = switcher ? 'plan' : storedMode;
  const setMode = (m: SprintMode) => {
    setModeState(m);
    try {
      localStorage.setItem(`tl-sprints-mode:${key}`, m);
    } catch {}
  };
  // Everything in the project: completed-sprint totals and "unfinished" counts must not depend on the view's filters.
  const { data: issues = [] } = useIssues(key, {}, { limit: '5000' });
  const update = useUpdateIssue();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const [editing, setEditing] = useState<Cycle | 'new' | null>(null);
  const [starting, setStarting] = useState<Cycle | null>(null);
  const [completing, setCompleting] = useState<Cycle | null>(null);
  const [showDone, setShowDone] = useState(false);
  // Multi-select of the planning view: ticked rows get the same bulk toolbar as the Issues list, and dragging
  // one of them moves the whole selection.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastClicked = useRef<string | null>(null);
  const qc = useQueryClient();
  // Filters and display options of the planning view, remembered per project in this browser. The epic strip sets
  // the same `epic` filter the Filters menu does. Sprint is not a filter here: the sections are the sprints.
  const [view, setView] = useState<{ filters: IssueFilters; display: DisplayProps }>(() => {
    let stored: { filters?: IssueFilters; display?: Partial<DisplayProps>; v?: number } = {};
    try {
      stored = JSON.parse(localStorage.getItem(`tl-sprints-view:${key}`) ?? '{}') ?? {};
    } catch {}
    // Every save stores the whole display, so views saved before v2 carry the old defaults (labels, epic and due
    // date off); those start again from the Issues list's defaults. Their filters are kept.
    const display = (stored.v ?? 1) >= PLAN_VIEW_VERSION ? stored.display : undefined;
    return { filters: stored.filters ?? {}, display: { ...PLAN_DISPLAY, ...display } };
  });
  const saveView = (next: typeof view) => {
    setView(next);
    try {
      localStorage.setItem(`tl-sprints-view:${key}`, JSON.stringify({ ...next, v: PLAN_VIEW_VERSION }));
    } catch {}
  };
  const { filters, display } = view;
  const setFilters = (f: IssueFilters) => saveView({ ...view, filters: f });
  const [q, setQ] = useState(filters.q ?? '');
  useEffect(() => {
    const t = setTimeout(() => {
      if ((filters.q ?? '') !== q) setFilters({ ...filters, q: q || undefined });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const { data: shown = [], isLoading } = useIssues(key, filters, { limit: '5000' });
  const { data: users = [] } = useUsers();
  const me = useMe().data?.user;
  const openPeek = usePeek();
  // Epics are shown as the strip above the sections, like on the Issues page, and are then not planned as tickets
  // themselves: they are left out of the sprint and backlog lists (Display → Epics lists them again).
  const epicStrip = filters.showEpics !== false;

  const byCycle = useMemo(() => {
    const m = new Map<string, Issue[]>();
    for (const i of shown) {
      if (epicStrip && i.type?.is_epic) continue;
      const k = i.cycle_id ?? 'none';
      m.set(k, [...(m.get(k) ?? []), i]);
    }
    // Manual order is sorted here; any other order is the one the server returned.
    if (!filters.orderBy || filters.orderBy === 'position') for (const list of m.values()) list.sort((a, b) => a.position - b.position || b.number - a.number);
    return m;
  }, [shown, epicStrip, filters.orderBy]);
  const inCycle = (cycleId: string) => issues.filter((i) => i.cycle_id === cycleId && !i.type?.is_epic);

  if (!project) return <div className="p-8"><Spinner /></div>;
  const edit = canEditProject(project);
  const epicType = project.types.find((t) => t.is_epic);
  const filterScope = { project, details: [project], users, me };
  const filtered = hasActiveFilters(filters);
  const active = project.cycles.find((c) => c.status === 'active');
  const planned = project.cycles.filter((c) => c.status === 'planned');
  const completed = project.cycles.filter((c) => c.status === 'completed');
  const backlog = (byCycle.get('none') ?? []).filter((i) => !isClosed(i));

  // Only rows that are on screen count: a selection never acts on issues a filter has since hidden.
  const sections = [...(active ? [active] : []), ...planned].map((c) => byCycle.get(c.id) ?? []).concat([backlog]);
  const picked = sections.flat().filter((i) => selected.has(i.id));
  const pickedIds = new Set(picked.map((i) => i.id));

  /** Tick or untick a row. Shift-click extends from the last clicked row, within the same sprint/backlog section. */
  const toggleSelect = (issue: Issue, shift: boolean) => {
    const anchor = lastClicked.current;
    lastClicked.current = issue.id;
    const list = sections.find((l) => l.some((i) => i.id === issue.id)) ?? [];
    const a = shift && anchor ? list.findIndex((i) => i.id === anchor) : -1;
    const b = list.findIndex((i) => i.id === issue.id);
    const next = new Set(pickedIds);
    if (a >= 0 && b >= 0) for (const i of list.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(i.id);
    else next.has(issue.id) ? next.delete(issue.id) : next.add(issue.id);
    setSelected(next);
  };
  const selectAll = (list: Issue[], on: boolean) => {
    const next = new Set(pickedIds);
    for (const i of list) on ? next.add(i.id) : next.delete(i.id);
    setSelected(next);
  };

  const onEnd = async (e: DragEndEvent) => {
    const issue = issues.find((i) => i.id === e.active.id);
    const lists: PlanList[] = [...(active ? [active] : []), ...planned].map((c): PlanList => ({ cycleId: c.id, issues: byCycle.get(c.id) ?? [] })).concat([{ cycleId: null, issues: backlog }]);
    const target = planTarget(e, lists);
    if (!issue || !target) return;
    // Dragging a ticked row takes the rest of the selection along.
    const moving = pickedIds.has(issue.id) ? picked : [issue];
    const label = project.cycles.find((c) => c.id === target.list.cycleId)?.name ?? 'the backlog';
    await applyPlanDrop({ moving, target, activeId: issue.id, manual, update, qc, label });
  };

  // Rows reorder by drag & drop only in manual order; sorted by anything else, a drop only changes the sprint.
  const manual = !filters.orderBy || filters.orderBy === 'position';
  const rowOpts = { display, filtered, selected: pickedIds, onSelect: edit ? toggleSelect : undefined, onSelectAll: selectAll, manual };

  const modals = (
    <>
      {editing && <CycleModal project={project} cycle={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {starting && <StartSprintModal project={project} cycle={starting} onClose={() => setStarting(null)} />}
      {completing && <CompleteSprintModal project={project} cycle={completing} unfinished={inCycle(completing.id).filter((i) => !isClosed(i)).length} onClose={() => setCompleting(null)} />}
    </>
  );

  // Default: the active sprint as columns (Jira-style sprint board); the backlog tab is for planning.
  if (mode === 'board' && active) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <IssuesExplorer
          key={active.id}
          projectKey={project.key}
          storageKey={`cycle:${active.id}`}
          baseFilters={{ cycle: active.id }}
          createDefaults={{ cycle_id: active.id }}
          defaultLayout="board"
          title={<Crumbs project={project}><Link to={`/p/${project.key}/cycles/${active.id}`} className="hover:underline">{active.name}</Link></Crumbs>}
          headerExtra={
            <>
              <SprintModeTabs mode={mode} onChange={setMode} />
              <PreviousSprintsMenu project={project} />
              {daysLeftLabel(active) && <span className="hidden text-xs font-normal text-zinc-500 lg:inline">{daysLeftLabel(active)}</span>}
              {edit && <Button size="sm" onClick={() => setCompleting(active)}><CheckCircle2 className="size-3.5" /> Complete sprint</Button>}
            </>
          }
        />
        {modals}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          <>
            <div className="relative hidden md:block">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="h-7 w-40 rounded-md border border-zinc-200 bg-transparent pl-7 pr-2 text-xs font-normal outline-none focus:border-brand-500 dark:border-zinc-700" />
            </div>
            {switcher}
            <FiltersMenu filters={filters} locked={PLAN_LOCKED} onChange={setFilters} scope={filterScope} />
            <DisplayMenu filters={filters} onChange={setFilters} display={display} onDisplay={(d) => saveView({ ...view, display: d })} hasProject layout="plan" hasEpics properties={PLAN_PROPERTIES} />
            {edit && <Button size="sm" variant="primary" onClick={() => setEditing('new')}><Plus className="size-3.5" /> Create sprint</Button>}
          </>
        }
      >
        <Crumbs project={project}>{switcher ? 'Issues' : 'Sprints & backlog'}</Crumbs>
        {!switcher && <SprintModeTabs mode="plan" onChange={setMode} boardDisabled={!active} />}
        <PreviousSprintsMenu project={project} />
      </PageHeader>
      <FilterChips filters={filters} locked={PLAN_LOCKED} onChange={setFilters} scope={filterScope} />
      {epicStrip && (
        <EpicStrip
          projectKeys={[project.key]}
          filters={filters}
          onChange={setFilters}
          onOpen={openPeek}
          onCreate={edit && epicType ? () => openCreateIssue({ projectKey: project.key, type_id: epicType.id }) : undefined}
        />
      )}
      <div className="flex-1 overflow-auto scrollbar-thin">
        {isLoading ? (
          <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={planCollision} onDragEnd={onEnd}>
            <div className={cx('w-full', picked.length > 0 && 'pb-24')}>
              {active ? (
                <SprintSection key={active.id} project={project} cycle={active} issues={byCycle.get(active.id) ?? []} edit={edit} {...rowOpts} onEdit={() => setEditing(active)} actions={edit && <Button size="sm" onClick={() => setCompleting(active)}><CheckCircle2 className="size-3.5" /> Complete sprint</Button>} />
              ) : (
                <div className="border-b border-zinc-100 px-4 py-4 text-center text-xs text-zinc-400 dark:border-zinc-800/70">No active sprint. Plan one below and start it when the team is ready.</div>
              )}
              {planned.map((c) => (
                <SprintSection key={c.id} project={project} cycle={c} issues={byCycle.get(c.id) ?? []} edit={edit} {...rowOpts} onEdit={() => setEditing(c)} actions={edit && !active && <Button size="sm" variant="primary" onClick={() => setStarting(c)}><Play className="size-3.5" /> Start sprint</Button>} />
              ))}
              <SprintSection project={project} cycle={null} issues={backlog} edit={edit} {...rowOpts} />
              {completed.length > 0 && (
                <section>
                  <div className="sticky top-0 z-10 flex min-h-9 items-center gap-2 border-b border-zinc-100 bg-zinc-50/95 px-4 py-1 text-[13px] backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/95">
                    <button onClick={() => setShowDone(!showDone)} className="flex items-center gap-2">
                      <span className="text-zinc-400">{showDone ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</span>
                      <span className="font-medium">Completed sprints</span>
                      <span className="text-zinc-400">{completed.length}</span>
                    </button>
                  </div>
                  {showDone && (
                    <div className="divide-y divide-zinc-100 border-b border-zinc-100 dark:divide-zinc-800/70 dark:border-zinc-800/70">
                      {completed.map((c) => {
                        const list = inCycle(c.id);
                        const done = list.filter((i) => i.state.category === 'completed');
                        return (
                          <Link key={c.id} to={`/p/${project.key}/cycles/${c.id}`} className="flex h-10 items-center gap-3 px-4 text-[13px] hover:bg-zinc-50 dark:hover:bg-zinc-900">
                            <RefreshCcw className="size-4 text-zinc-400" />
                            <span className="font-medium">{c.name}</span>
                            <span className="text-xs text-zinc-500">{fmtDate(c.start_date)} – {fmtDate(c.end_date)}</span>
                            <span className="ml-auto text-xs text-zinc-500">{done.length} issues · {pts(done)} pts completed</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}
            </div>
          </DndContext>
        )}
      </div>
      {picked.length > 0 && <BulkBar ids={picked.map((i) => i.id)} project={project} onClear={() => setSelected(new Set())} />}
      {modals}
    </div>
  );
}

/**
 * Whether a section of the planning view (a sprint, or the backlog as 'none') is unfolded. Folded sections are
 * remembered per project in this browser, so a parked sprint stays folded the next time the page opens.
 */
function useSectionOpen(projectKey: string, sectionId: string) {
  const storeKey = `tl-sprints-folded:${projectKey}`;
  const read = (): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(storeKey) ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const [open, setOpenState] = useState(() => !read().includes(sectionId));
  const setOpen = (next: boolean) => {
    setOpenState(next);
    try {
      // Re-read so sections toggled since this one mounted are not overwritten.
      const folded = read().filter((id) => id !== sectionId);
      if (!next) folded.push(sectionId);
      if (folded.length) localStorage.setItem(storeKey, JSON.stringify(folded));
      else localStorage.removeItem(storeKey);
    } catch {}
  };
  return [open, setOpen] as const;
}

/**
 * One sprint (or the backlog, `cycle` null) of the planning view. On an aggregated board's combined backlog a section
 * holds several projects' issues: `rowProject` gives each row its own project and `badge` names a sprint's project in
 * its header.
 */
function SprintSection({ project, cycle, sprints, issues, edit, onEdit, actions, display, filtered, selected, onSelect, onSelectAll, rowProject, badge, foldKey, manual }: { project: ProjectDetail; cycle: Cycle | null; sprints?: { project: ProjectDetail; cycle: Cycle }[]; issues: Issue[]; edit: boolean; onEdit?: () => void; actions?: ReactNode; display: DisplayProps; filtered: boolean; selected: Set<string>; onSelect?: (i: Issue, shift: boolean) => void; onSelectAll: (list: Issue[], on: boolean) => void; rowProject?: (i: Issue) => ProjectDetail | undefined; badge?: ReactNode; foldKey?: string; manual: boolean }) {
  const sectionId = sprints ? ACTIVE_SPRINTS : (cycle?.id ?? 'none');
  const { setNodeRef, isOver } = useDroppable({ id: `cycle:${sectionId}`, disabled: !edit });
  const [open, setOpen] = useSectionOpen(foldKey ?? project.key, sectionId);
  const qc = useQueryClient();
  const done = issues.filter(isClosed);
  const ticked = issues.filter((i) => selected.has(i.id)).length;
  const remove = async () => {
    if (!cycle || !confirm(`Delete ${cycle.name}? Its issues move back to the backlog.`)) return;
    try {
      await api(`/api/projects/${project.key}/cycles/${cycle.id}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['project', project.key] });
      qc.invalidateQueries({ queryKey: ['issues'] });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    // Full-width group like the Issues list: a sticky header bar, rows edge to edge, a ring while a drag is over it.
    <section ref={setNodeRef} className={cx(isOver && 'bg-brand-50/60 ring-2 ring-inset ring-brand-500 dark:bg-brand-600/10')}>
      <div
        className={cx('sticky top-0 z-10 flex min-h-9 items-center gap-2 border-b border-zinc-100 bg-zinc-50/95 px-4 py-1 text-[13px] backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/95', isOver && '!bg-brand-50 dark:!bg-brand-600/20')}
      >
        <button onClick={() => setOpen(!open)} className="text-zinc-400">
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        {/* Ticks every row of this sprint/backlog, or clears them when all are ticked already. */}
        {onSelect && open && issues.length > 0 && (
          <input
            type="checkbox"
            aria-label={`Select all issues in ${sprints ? 'the active sprints' : (cycle?.name ?? 'the backlog')}`}
            title="Select all"
            checked={ticked === issues.length}
            ref={(el) => { if (el) el.indeterminate = ticked > 0 && ticked < issues.length; }}
            onChange={() => onSelectAll(issues, ticked < issues.length)}
            className="size-3.5 shrink-0 accent-brand-600"
          />
        )}
        {badge}
        {/* The title is a size larger than the details after it; centred on its box it reads a pixel low, so it is lifted. */}
        {sprints ? (
          <>
            <span className="relative -top-px font-medium">Active sprints</span>
            <span className="rounded bg-green-100 px-1.5 text-[11px] font-medium text-green-700 dark:bg-green-500/15 dark:text-green-400">Active</span>
            {/* One chip per project's sprint, linking to it. */}
            {sprints.map(({ project: p, cycle: c }) => (
              <Link key={c.id} to={`/p/${p.key}/cycles/${c.id}`} title={c.start_date || c.end_date ? `${fmtDate(c.start_date)} – ${fmtDate(c.end_date)}` : undefined} className="hidden shrink-0 items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600 hover:underline sm:flex dark:bg-zinc-800 dark:text-zinc-300">
                <ProjectIcon project={p} size={12} />
                <span className="font-semibold">{p.key}</span> {c.name}
                {daysLeftLabel(c) && <span className="text-zinc-400">· {daysLeftLabel(c)}</span>}
              </Link>
            ))}
          </>
        ) : cycle ? (
          <Link to={`/p/${project.key}/cycles/${cycle.id}`} className="relative -top-px font-medium hover:underline">{cycle.name}</Link>
        ) : (
          <span className="relative -top-px font-medium">Backlog</span>
        )}
        {cycle?.status === 'active' && <span className="rounded bg-green-100 px-1.5 text-[11px] font-medium text-green-700 dark:bg-green-500/15 dark:text-green-400">Active</span>}
        {cycle && (cycle.start_date || cycle.end_date) && <span className="text-xs text-zinc-500">{fmtDate(cycle.start_date)} – {fmtDate(cycle.end_date)}</span>}
        <span className="text-xs text-zinc-400">{issues.length} issues · {pts(issues)} pts</span>
        <div className="ml-auto flex items-center gap-1.5">
          {(cycle || sprints) && issues.length > 0 && (
            <span className="hidden w-32 items-center gap-2 text-xs text-zinc-500 sm:flex">
              <ProgressBar value={done.length} total={issues.length} /> {Math.round((done.length / issues.length) * 100)}%
            </span>
          )}
          {actions}
          {edit && !sprints && (
            <Button size="sm" variant="ghost" onClick={() => openCreateIssue({ projectKey: project.key, cycle_id: cycle?.id ?? null })} title="Add issue">
              <Plus className="size-3.5" />
            </Button>
          )}
          {cycle && edit && (
            <Popover width={180} align="end" trigger={({ toggle }) => <Button size="sm" variant="ghost" onClick={toggle}><MoreHorizontal className="size-4" /></Button>}>
              {(close) => (
                <>
                  <MenuItem icon={<Pencil className="size-3.5" />} onClick={() => { close(); onEdit?.(); }}>Edit sprint</MenuItem>
                  <MenuItem icon={<Trash2 className="size-3.5" />} danger onClick={() => { close(); remove(); }}>Delete sprint</MenuItem>
                </>
              )}
            </Popover>
          )}
        </div>
      </div>
      {cycle?.goal && open && <div className="border-b border-zinc-100 px-10 py-1.5 text-xs text-zinc-500 dark:border-zinc-800/70">Goal: {cycle.goal}</div>}
      {open && (
        <div>
          {/* Rows are sortable: dropped on a row, the dragged issues take its place (see planPositions). */}
          <SortableContext items={issues.map((i) => i.id)} strategy={manual ? verticalListSortingStrategy : noShift}>
            {issues.map((i) => (
              <SectionRow key={i.id} issue={i} project={rowProject ? rowProject(i) : project} edit={edit} display={display} selected={selected.has(i.id)} selectedCount={selected.size} onSelect={onSelect} accent={!!rowProject} />
            ))}
          </SortableContext>
          {!issues.length && <div className="border-b border-zinc-100 px-4 py-4 text-center text-xs text-zinc-400 dark:border-zinc-800/70">{filtered ? 'No issues match the filters' : cycle || sprints ? 'Drag issues here from the backlog' : 'Backlog is empty'}</div>}
        </div>
      )}
    </section>
  );
}

/** A row of a sprint section. On the combined backlog it can only be dragged or ticked by someone who can edit its project. */
function SectionRow({ project, edit, onSelect, ...rest }: { issue: Issue; project: ProjectDetail | undefined; edit: boolean; display: DisplayProps; selected: boolean; selectedCount: number; onSelect?: (i: Issue, shift: boolean) => void; accent: boolean }) {
  if (!project) return null; // its project's details are still loading
  const can = edit && canEditProject(project);
  return <DraggableIssueRow {...rest} project={project} disabled={!can} onSelect={can ? onSelect : undefined} />;
}

/** IssueRow's default: the state as its icon only, as on the Issues list. */
const PLAN_ROW_FILTERS: IssueFilters = {};

/**
 * A sprint/backlog row: the Issues list row (same badges, and labels, epic, dates, points, assignee and state can be
 * changed in place), made draggable. `accent`: a row of a cross-project list; IssueRow then looks up the row's own
 * project, and the row's tooltip names it.
 */
function DraggableIssueRow({ issue, project, disabled, display, selected, selectedCount, onSelect, accent }: { issue: Issue; project: ProjectDetail; disabled: boolean; display: DisplayProps; selected: boolean; selectedCount: number; onSelect?: (i: Issue, shift: boolean) => void; accent?: boolean }) {
  const { setNodeRef, attributes, listeners, isDragging, transform, transition } = useSortable({ id: issue.id, disabled });
  const peek = usePeek();
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      title={accent ? project.name : undefined}
      className={cx('relative bg-white last:[&>div]:border-b-0 dark:bg-zinc-950', isDragging && 'z-30 shadow-lg')}
    >
      <IssueRow
        issue={issue}
        project={accent ? undefined : project}
        issues={[]}
        users={[]}
        filters={PLAN_ROW_FILTERS}
        display={{ ...display, cycle: false, subIssues: false }}
        openPeek={peek}
        selected={selected}
        anySelected={selectedCount > 0}
        onSelect={onSelect}
      />
      {isDragging && selected && selectedCount > 1 && <span className="absolute left-10 top-1/2 -translate-y-1/2 rounded-full bg-brand-600 px-1.5 text-[11px] font-medium text-white">{selectedCount} issues</span>}
    </div>
  );
}

/** Quick sprint lengths, shared by "Create/Edit sprint" and "Start sprint": the end date becomes start + N weeks. */
function RangePresets({ onPick }: { onPick: (days: number) => void }) {
  return (
    <div className="col-span-2 flex gap-1">
      {[7, 14, 21].map((d) => (
        <button type="button" key={d} onClick={() => onPick(d)} className="rounded bg-zinc-100 px-2 py-0.5 text-xs hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700">{d / 7} week{d > 7 ? 's' : ''}</button>
      ))}
    </div>
  );
}

/**
 * Where a sprint without a start date begins: the day the last open sprint ends, because the team completes a
 * sprint and starts the next one on the same day. Never in the past, and today when no open sprint has an end date.
 */
function nextSprintStart(project: ProjectDetail, self: Cycle | null): string {
  const ends = project.cycles.filter((c) => c.status !== 'completed' && c.id !== self?.id && c.end_date).map((c) => c.end_date!);
  const last = ends.sort().at(-1);
  return last && last > todayStr() ? last : todayStr();
}

function CycleModal({ project, cycle, onClose }: { project: ProjectDetail; cycle: Cycle | null; onClose: () => void }) {
  const [f, setF] = useState({ name: cycle?.name ?? '', goal: cycle?.goal ?? '', start_date: cycle?.start_date ?? '', end_date: cycle?.end_date ?? '' });
  const qc = useQueryClient();
  const save = async () => {
    try {
      const body = { name: f.name.trim() || undefined, goal: f.goal, start_date: f.start_date || null, end_date: f.end_date || null };
      if (cycle) await api(`/api/projects/${project.key}/cycles/${cycle.id}`, { method: 'PATCH', body });
      else await api(`/api/projects/${project.key}/cycles`, { body });
      qc.invalidateQueries({ queryKey: ['project', project.key] });
      onClose();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Modal open onClose={onClose} title={cycle ? 'Edit sprint' : 'Create sprint'} width={480}>
      <div className="space-y-3 p-4">
        <Field label="Name" hint={!cycle ? 'Leave empty for an automatic name' : undefined}>
          <Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={`${project.key} Sprint ${project.cycles.length + 1}`} />
        </Field>
        <Field label="Goal">
          <Textarea value={f.goal} onChange={(e) => setF({ ...f, goal: e.target.value })} className="min-h-16 font-sans" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start date"><Input type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field label="End date"><Input type="date" value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></Field>
          <RangePresets onPick={(d) => { const start = f.start_date || nextSprintStart(project, cycle); setF({ ...f, start_date: start, end_date: addDays(start, d) }); }} />
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={save}>{cycle ? 'Save' : 'Create sprint'}</Button>
      </div>
    </Modal>
  );
}

function StartSprintModal({ project, cycle, onClose }: { project: ProjectDetail; cycle: Cycle; onClose: () => void }) {
  const [start, setStart] = useState(cycle.start_date ?? todayStr());
  const [end, setEnd] = useState(cycle.end_date ?? addDays(todayStr(), 14));
  const qc = useQueryClient();
  const go = async () => {
    try {
      await api(`/api/projects/${project.key}/cycles/${cycle.id}`, { method: 'PATCH', body: { start_date: start, end_date: end } });
      await api(`/api/projects/${project.key}/cycles/${cycle.id}/start`, { body: {} });
      qc.invalidateQueries({ queryKey: ['project', project.key] });
      qc.invalidateQueries({ queryKey: ['issues'] });
      toast(`${cycle.name} started`);
      onClose();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Start ${cycle.name}`} width={440}>
      <div className="grid grid-cols-2 gap-3 p-4">
        <Field label="Start date"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="End date"><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        <RangePresets onPick={(d) => setEnd(addDays(start, d))} />
      </div>
      <div className="flex justify-end gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={go} disabled={!start || !end || end < start}><Play className="size-3.5" /> Start sprint</Button>
      </div>
    </Modal>
  );
}

function CompleteSprintModal({ project, cycle, unfinished, onClose }: { project: ProjectDetail; cycle: Cycle; unfinished: number; onClose: () => void }) {
  const planned = project.cycles.filter((c) => c.status === 'planned');
  const [moveTo, setMoveTo] = useState<string>('none');
  const qc = useQueryClient();
  const go = async () => {
    try {
      await api(`/api/projects/${project.key}/cycles/${cycle.id}/complete`, { body: { moveTo: moveTo === 'none' ? null : moveTo } });
      qc.invalidateQueries({ queryKey: ['project', project.key] });
      qc.invalidateQueries({ queryKey: ['issues'] });
      toast(`${cycle.name} completed`);
      onClose();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Complete ${cycle.name}`} width={460}>
      <div className="space-y-3 p-4 text-sm">
        {unfinished ? (
          <>
            <p>
              <b>{unfinished}</b> issue{unfinished > 1 ? 's are' : ' is'} not finished. Move {unfinished > 1 ? 'them' : 'it'} to:
            </p>
            <div className="space-y-1">
              {[{ id: 'none', name: 'Backlog' }, ...planned].map((c) => (
                <label key={c.id} className="flex items-center gap-2 rounded-md border border-zinc-200 px-3 py-2 dark:border-zinc-700">
                  <input type="radio" checked={moveTo === c.id} onChange={() => setMoveTo(c.id)} className="accent-brand-600" />
                  {c.name}
                </label>
              ))}
            </div>
          </>
        ) : (
          <p>All issues in this sprint are done. Nice work!</p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={go}>Complete sprint</Button>
      </div>
    </Modal>
  );
}

// ---------- Sprint detail ----------
interface Report { total_issues: number; done_issues: number; total_points: number; done_points: number; burndown: { date: string; remaining: number | null; ideal: number }[] }

export function CycleDetailPage() {
  const { key, cycleId } = useParams();
  const { data: project } = useProject(key);
  const cycle = project?.cycles.find((c) => c.id === cycleId);
  const { data: report } = useQuery({ queryKey: ['cycle-report', cycleId], queryFn: () => api<Report>(`/api/projects/${key}/cycles/${cycleId}/report`), enabled: !!cycleId });
  if (project && !cycle) return <Empty title="Sprint not found" />;
  const daysLeft = cycle?.end_date && cycle.status !== 'completed' ? diffDays(todayStr(), cycle.end_date) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {cycle && (
        <div className="shrink-0 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex flex-wrap items-start gap-6">
            <div className="min-w-[220px] flex-1 space-y-1">
              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <Link to={`/p/${key}/cycles`} className="hover:underline">Sprints</Link> /
                <span className={cx('rounded px-1.5 font-medium', cycle.status === 'active' ? 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-400' : 'bg-zinc-100 dark:bg-zinc-800')}>{cycle.status}</span>
              </div>
              <div className="text-lg font-semibold">{cycle.name}</div>
              <div className="text-xs text-zinc-500">{fmtDate(cycle.start_date) || 'No start'} – {fmtDate(cycle.end_date) || 'No end'}</div>
              {cycle.goal && <div className="text-sm text-zinc-600 dark:text-zinc-400">{cycle.goal}</div>}
              {report && (
                <div className="flex gap-2 pt-2">
                  <Stat label="Issues" value={`${report.done_issues}/${report.total_issues}`} />
                  <Stat label="Points" value={`${report.done_points}/${report.total_points}`} />
                  {daysLeft !== null && <Stat label={daysLeft >= 0 ? 'Days left' : 'Days over'} value={String(Math.abs(daysLeft))} />}
                </div>
              )}
            </div>
            {report && report.burndown.length > 1 && <Burndown data={report.burndown} />}
          </div>
        </div>
      )}
      {cycleId && <IssuesExplorer key={cycleId} projectKey={key} storageKey={`cycle:${cycleId}`} baseFilters={{ cycle: cycleId }} createDefaults={{ cycle_id: cycleId }} defaultLayout="board" title={<Crumbs project={project}>{cycle?.name ?? 'Sprint'}</Crumbs>} />}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-zinc-200 px-3 py-1.5 dark:border-zinc-800">
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className="text-sm font-semibold tabular-nums">{value}</div>
    </div>
  );
}

/** Burndown in points: ideal (dashed) vs remaining (solid). */
function Burndown({ data }: { data: Report['burndown'] }) {
  const W = 380;
  const H = 150;
  const pad = { l: 28, r: 8, t: 8, b: 20 };
  const max = Math.max(1, ...data.map((d) => Math.max(d.ideal, d.remaining ?? 0)));
  const x = (i: number) => pad.l + (i / (data.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const ideal = data.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(d.ideal)}`).join(' ');
  const actualPts = data.map((d, i) => (d.remaining == null ? null : [x(i), y(d.remaining)] as const)).filter(Boolean) as (readonly [number, number])[];
  const actual = actualPts.map(([px, py], i) => `${i ? 'L' : 'M'}${px},${py}`).join(' ');
  return (
    <figure className="shrink-0">
      <svg width={W} height={H} className="text-zinc-400" role="img" aria-label="Sprint burndown chart">
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(max * t)} y2={y(max * t)} stroke="currentColor" strokeOpacity={0.15} />
            <text x={pad.l - 4} y={y(max * t) + 3} textAnchor="end" fontSize={10} fill="currentColor">{Math.round(max * t)}</text>
          </g>
        ))}
        <path d={ideal} fill="none" stroke="currentColor" strokeDasharray="4 4" strokeWidth={1.5} />
        <path d={actual} fill="none" stroke="#4f46e5" strokeWidth={2} />
        {actualPts.length > 0 && <circle cx={actualPts[actualPts.length - 1][0]} cy={actualPts[actualPts.length - 1][1]} r={3} fill="#4f46e5" />}
        <text x={pad.l} y={H - 4} fontSize={10} fill="currentColor">{fmtDate(data[0].date)}</text>
        <text x={W - pad.r} y={H - 4} fontSize={10} textAnchor="end" fill="currentColor">{fmtDate(data[data.length - 1].date)}</text>
      </svg>
      <figcaption className="flex gap-3 text-[11px] text-zinc-500">
        <span className="flex items-center gap-1"><span className="h-0.5 w-3 bg-brand-600" /> Remaining points</span>
        <span className="flex items-center gap-1"><span className="h-0 w-3 border-t border-dashed border-zinc-400" /> Ideal</span>
      </figcaption>
    </figure>
  );
}

// ---------- Epics (issues of an epic type; their direct children are the epic's issues) ----------
const epicClosed = (e: Epic) => e.state_category === 'completed' || e.state_category === 'cancelled';

function EpicMeta({ epic }: { epic: Epic }) {
  const users = useUserMap();
  return (
    <>
      <span className="flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
        <StateIcon category={epic.state_category} color={epic.state_color} className="size-3" /> {epic.state_name}
      </span>
      {(epic.start_date || epic.due_date) && <span className="text-zinc-500">{fmtDate(epic.start_date)} → {fmtDate(epic.due_date)}</span>}
      <span className="ml-auto">{epic.lead_id && <Avatar user={users.get(epic.lead_id)} size={18} />}</span>
    </>
  );
}

/** Changes an epic's colour from the Epics page and the epic's own page (the issue sidebar has the same control). */
function EpicColorButton({ epic, small }: { epic: Epic; small?: boolean }) {
  const qc = useQueryClient();
  const save = async (color: string) => {
    if (color === epic.color?.toLowerCase()) return;
    // Show the new colour at once; the refetch below settles it either way.
    for (const [qk, list] of qc.getQueriesData<Epic[]>({ queryKey: ['epics'] })) {
      if (Array.isArray(list)) qc.setQueryData(qk, list.map((x) => (x.id === epic.id ? { ...x, color } : x)));
    }
    try {
      await api(`/api/issues/${epic.key}`, { method: 'PATCH', body: { color } });
    } catch (err) {
      toastError(err);
    }
    await Promise.all([qc.invalidateQueries({ queryKey: ['epics'] }), qc.invalidateQueries({ queryKey: ['issues'] }), qc.invalidateQueries({ queryKey: ['issue'] })]);
  };
  return (
    <ColorPicker value={epicColor(epic)} onChange={save} swatchClassName={small ? 'size-4 rounded' : undefined} />
  );
}

export function EpicsPage() {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const { data: epics = [], isLoading } = useEpics(key);
  const [showClosed, setShowClosed] = useState(false);
  const [q, setQ] = useState('');
  const edit = canEditProject(project);
  const qc = useQueryClient();
  const [deleting, setDeleting] = useState<Epic | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  // Enter or leaving the field saves; Escape or an empty or unchanged title does not. The ref covers a blur that fires while the field is being removed after Escape.
  const renameCancelled = useRef(false);
  const rename = async (e: Epic) => {
    const title = renaming?.id === e.id ? renaming.title.trim() : '';
    setRenaming(null);
    if (renameCancelled.current || !title || title === e.title) return;
    try {
      await api(`/api/issues/${e.key}`, { method: 'PATCH', body: { title } });
      await Promise.all([qc.invalidateQueries({ queryKey: ['epics'] }), qc.invalidateQueries({ queryKey: ['issues'] }), qc.invalidateQueries({ queryKey: ['issue'] })]);
    } catch (err) {
      toastError(err);
    }
  };
  const epicType = project?.types.find((t) => t.is_epic);
  const closedCount = epics.filter(epicClosed).length;
  const needle = q.trim().toLowerCase();
  const shown = epics.filter((e) => (showClosed || !epicClosed(e)) && (!needle || e.title.toLowerCase().includes(needle) || e.key.toLowerCase().includes(needle)));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          <>
            <div className="relative hidden md:block">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter epics" className="h-7 w-52 rounded-md border border-zinc-200 bg-transparent pl-7 pr-2 text-xs font-normal outline-none focus:border-brand-500 dark:border-zinc-700" />
            </div>
            {closedCount > 0 && (
              <span className="px-1.5">
                <Toggle checked={showClosed} onChange={setShowClosed} label={<span className="text-xs font-normal text-zinc-500">Show done ({closedCount})</span>} />
              </span>
            )}
            {edit && epicType && <Button size="sm" variant="primary" onClick={() => openCreateIssue({ projectKey: key, type_id: epicType.id })}><Plus className="size-3.5" /> New epic</Button>}
          </>
        }
      >
        <Crumbs project={project}>Epics</Crumbs>
      </PageHeader>
      <div className="flex-1 overflow-auto p-4 scrollbar-thin">
        {isLoading ? (
          <Spinner />
        ) : !shown.length ? (
          <Empty icon={<Zap className="size-10" />} title={epics.length ? 'No matching epics' : 'No epics yet'}>
            {epics.length ? 'Try another filter, or show done epics.' : 'Epics are issues of the Epic type; issues whose parent is an epic belong to it.'}
          </Empty>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((e) => (
              // The actions sit beside the card link, not inside it, so clicking them (or the colour popover) never follows the link.
              <div key={e.id} className="group/epic relative">
                <Link to={`/p/${key}/epics/${e.key}`} className="block h-full rounded-lg border border-l-4 border-zinc-200 p-3 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700" style={{ borderLeftColor: epicColor(e) }}>
                  <div className="text-xs text-zinc-500">{e.key}</div>
                  {renaming?.id === e.id ? (
                    <input
                      autoFocus
                      value={renaming.title}
                      aria-label={`Title of ${e.key}`}
                      onChange={(ev) => setRenaming({ id: e.id, title: ev.target.value })}
                      onFocus={(ev) => ev.target.select()}
                      onClick={(ev) => ev.preventDefault()}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter') {
                          ev.preventDefault();
                          ev.currentTarget.blur();
                        } else if (ev.key === 'Escape') {
                          ev.preventDefault();
                          renameCancelled.current = true;
                          setRenaming(null);
                        }
                      }}
                      onBlur={() => rename(e)}
                      className="-mx-1 w-[calc(100%+0.5rem)] rounded border border-brand-500 bg-transparent px-1 font-medium outline-none"
                    />
                  ) : (
                    <div className="truncate font-medium">{e.title}</div>
                  )}
                  <div className="mt-3 flex items-center gap-2 text-xs"><EpicMeta epic={e} /></div>
                  <div className="mt-2 flex items-center gap-2 text-xs text-zinc-500">
                    <ProgressBar value={e.done} total={e.total} />
                    <span className="shrink-0 tabular-nums">{e.done}/{e.total}</span>
                  </div>
                </Link>
                  {edit && renaming?.id !== e.id && (
                    <div className="absolute right-2 top-2 flex items-center gap-0.5 opacity-0 focus-within:opacity-100 group-hover/epic:opacity-100">
                      <span className="inline-flex rounded p-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"><EpicColorButton epic={e} small /></span>
                      <button
                        type="button"
                        title="Rename"
                        aria-label={`Rename ${e.key}`}
                        onClick={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          renameCancelled.current = false;
                          setRenaming({ id: e.id, title: e.title });
                        }}
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      {/* Only an epic without issues can be deleted here; one with issues has to be emptied first. */}
                      {e.total === 0 && (
                        <button
                          type="button"
                          title="Delete this empty epic"
                          aria-label={`Delete ${e.key}`}
                          onClick={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            setDeleting(e);
                          }}
                          className="rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </div>
                  )}
              </div>
            ))}
          </div>
        )}
      </div>
      <Modal open={!!deleting} onClose={() => setDeleting(null)} width={440} title={`Delete ${deleting?.key ?? 'epic'}?`}>
        <div className="space-y-4 p-4 text-sm">
          <p className="text-zinc-600 dark:text-zinc-300">
            This permanently deletes the epic <span className="font-medium">{deleting?.title}</span> with its comments, activity and attachments. No issues are attached to it. This cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (!deleting) return;
                try {
                  await api(`/api/issues/${deleting.key}`, { method: 'DELETE' });
                  toast(`${deleting.key} deleted`);
                  setDeleting(null);
                  await Promise.all([qc.invalidateQueries({ queryKey: ['epics'] }), qc.invalidateQueries({ queryKey: ['issues'] })]);
                } catch (err) {
                  toastError(err);
                }
              }}
            >
              Delete epic
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export function EpicDetailPage() {
  const { key, epicKey } = useParams();
  const { data: project } = useProject(key);
  const { data: epics = [], isLoading } = useEpics(key);
  const openPeek = usePeek();
  const e = epics.find((x) => x.key === epicKey || x.id === epicKey);
  if (!isLoading && !e) return <Empty title="Epic not found" />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {e && (
        <div className="flex shrink-0 flex-wrap items-center gap-4 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="min-w-0 flex-1">
            <div className="text-xs text-zinc-500">
              <Link to={`/p/${key}/epics`} className="hover:underline">Epics</Link> /{' '}
              <button onClick={() => openPeek(e.key)} className="hover:underline">{e.key}</button>
            </div>
            <div className="flex items-center gap-2">
              {canEditProject(project) ? <EpicColorButton epic={e} small /> : <span className="size-4 shrink-0 rounded" style={{ background: epicColor(e) }} />}
              <button onClick={() => openPeek(e.key)} className="text-left text-lg font-semibold hover:underline">{e.title}</button>
            </div>
          </div>
          <div className="flex items-center gap-4 text-xs">
            <EpicMeta epic={e} />
            <span className="flex w-40 items-center gap-2 text-zinc-500"><ProgressBar value={e.done} total={e.total} /> {e.done}/{e.total}</span>
          </div>
        </div>
      )}
      {e && <IssuesExplorer key={e.id} projectKey={key} storageKey={`epic:${e.id}`} baseFilters={{ parent: e.id }} createDefaults={{ parent_id: e.id }} title={<Crumbs project={project}>{e.title}</Crumbs>} />}
    </div>
  );
}

// ---------- Archives ----------
export function ArchivesPage() {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const [q, setQ] = useState('');
  const { data: issues = [], isLoading } = useIssues(key, { q: q || undefined, orderBy: 'updated' }, { archived: 'true' });
  const qc = useQueryClient();
  const peek = usePeek();
  const edit = canEditProject(project);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only what is listed counts: a search that hides a ticked issue takes it out of the selection.
  const picked = issues.filter((i) => selected.has(i.id));
  const allPicked = issues.length > 0 && picked.length === issues.length;
  const lastClicked = useRef<string | null>(null);
  // Same as the list view: shift-click ticks every row between the last clicked one and this one.
  const toggle = (id: string, shift: boolean) => {
    const anchor = lastClicked.current;
    lastClicked.current = id;
    const a = shift && anchor ? issues.findIndex((i) => i.id === anchor) : -1;
    const b = issues.findIndex((i) => i.id === id);
    setSelected((prev) => {
      const next = new Set(prev);
      if (a >= 0 && b >= 0) {
        for (const i of issues.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(i.id);
        return next;
      }
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const plural = (n: number) => `${n} issue${n === 1 ? '' : 's'}`;
  // One request per issue; whatever fails (deleting needs the reporter or a project admin) stays ticked.
  const run = async (list: Issue[], request: (i: Issue) => Promise<unknown>, verb: string) => {
    setBusy(true);
    const failed = new Set<string>();
    for (const i of list) await request(i).catch(() => failed.add(i.id));
    setBusy(false);
    await qc.invalidateQueries({ queryKey: ['issues'] });
    qc.invalidateQueries({ queryKey: ['epics'] });
    const done = list.length - failed.size;
    if (done) toast(`${plural(done)} ${verb}`);
    if (failed.size) toastError(`${plural(failed.size)} could not be ${verb}`);
    setSelected(failed);
  };
  const restore = (list: Issue[]) => run(list, (i) => api(`/api/issues/${i.key}/archive`, { method: 'DELETE' }), 'restored');
  const remove = (list: Issue[]) => run(list, (i) => api(`/api/issues/${i.key}`, { method: 'DELETE' }), 'deleted');
  // The sweep: every closed issue that is not in an active or planned sprint. Project admins only; counted first.
  const canSweep = !!project && project.my_role === 'admin';
  const [sweep, setSweep] = useState<number | null>(null);
  const openSweep = async () => {
    try {
      const r = await api<{ matching: number }>(`/api/projects/${project!.id}/archive-closed`, { method: 'POST', body: { dry_run: true } });
      if (r.matching) setSweep(r.matching);
      else toast('Nothing to archive: every closed issue is archived or in a current sprint');
    } catch (e: any) {
      toastError(e.message);
    }
  };
  const runSweep = async () => {
    setBusy(true);
    try {
      const r = await api<{ archived: number }>(`/api/projects/${project!.id}/archive-closed`, { method: 'POST', body: {} });
      toast(`${plural(r.archived)} archived`);
      await qc.invalidateQueries({ queryKey: ['issues'] });
      qc.invalidateQueries({ queryKey: ['epics'] });
    } catch (e: any) {
      toastError(e.message);
    }
    setBusy(false);
    setSweep(null);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          <>
            {canSweep && (
              <Button size="sm" disabled={busy} onClick={openSweep} title="Archive every Done or Cancelled issue that is not in an active or planned sprint">
                <Archive className="size-3.5" /> Archive closed issues
              </Button>
            )}
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search archived issues" className="h-7 w-56 text-xs" />
          </>
        }
      >
        <Crumbs project={project}>Archives</Crumbs>
        <span className="text-xs font-normal text-zinc-400">{issues.length}</span>
      </PageHeader>
      {edit && issues.length > 0 && (
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-4 text-[13px] dark:border-zinc-800 dark:bg-zinc-900">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              className="size-3.5"
              checked={allPicked}
              ref={(el) => {
                if (el) el.indeterminate = picked.length > 0 && !allPicked;
              }}
              onChange={() => setSelected(allPicked ? new Set() : new Set(issues.map((i) => i.id)))}
            />
            <span className="text-zinc-600 dark:text-zinc-300">{picked.length ? `${picked.length} selected` : 'Select all'}</span>
          </label>
          {picked.length > 0 && (
            <span className="ml-auto flex items-center gap-2">
              <Button size="sm" disabled={busy} onClick={() => restore(picked)}>
                <ArchiveRestore className="size-3.5" /> Restore
              </Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
                <Trash2 className="size-3.5" /> Delete permanently
              </Button>
            </span>
          )}
        </div>
      )}
      <div className="flex-1 overflow-auto scrollbar-thin">
        {isLoading ? (
          <div className="p-4"><Spinner /></div>
        ) : !issues.length ? (
          <Empty icon={<ArchiveRestore className="size-10" />} title="No archived issues">Archive completed or cancelled issues from the issue menu, or enable auto-archive in project settings.</Empty>
        ) : (
          issues.map((i) => (
            <div key={i.id} onClick={() => peek(i.key)} className={cx('flex h-10 cursor-pointer items-center gap-2 border-b border-zinc-100 px-4 text-[13px] hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900', selected.has(i.id) && 'bg-brand-50 dark:bg-brand-600/10')}>
              {edit && <input type="checkbox" className="size-3.5 shrink-0" aria-label={`Select ${i.key}`} checked={selected.has(i.id)} onClick={(e) => { e.stopPropagation(); toggle(i.id, e.shiftKey); }} onChange={() => {}} />}
              <Archive className="size-3.5 shrink-0 text-zinc-400" />
              <span className="w-20 shrink-0 text-xs text-zinc-500">{i.key}</span>
              <TypeIcon type={i.type} className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">{i.title}</span>
              <span className="text-xs text-zinc-500">was {i.state.name} · archived {i.archived_at ? timeAgo(i.archived_at) : ''}</span>
              {edit && (
                <Button size="sm" disabled={busy} onClick={(e) => { e.stopPropagation(); restore([i]); }}>
                  <ArchiveRestore className="size-3.5" /> Restore
                </Button>
              )}
            </div>
          ))
        )}
      </div>
      <Modal open={sweep !== null} onClose={() => setSweep(null)} width={440} title={`Archive ${plural(sweep ?? 0)}?`}>
        <div className="space-y-4 p-4 text-sm">
          <p className="text-zinc-600 dark:text-zinc-300">
            Every Done or Cancelled issue of this project that is not in an active or planned sprint moves to the archive. Open issues, the backlog and the current sprint stay as they are. Archived issues can be restored from this page.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSweep(null)}>Cancel</Button>
            <Button disabled={busy} onClick={runSweep}>Archive</Button>
          </div>
        </div>
      </Modal>
      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} width={440} title={`Delete ${plural(picked.length)} permanently?`}>
        <div className="space-y-4 p-4 text-sm">
          <p className="text-zinc-600 dark:text-zinc-300">
            This permanently deletes the selected {picked.length === 1 ? 'issue' : 'issues'} with their comments, activity and attachments. Sub-issues are kept but lose their parent. This cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                remove(picked);
              }}
            >
              Delete {plural(picked.length)}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
