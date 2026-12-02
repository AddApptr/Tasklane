import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarDays, ChartNoAxesGantt, Kanban, List, Search, Table } from 'lucide-react';
import { useIssues, useMe, useProject, useProjectDetails, useProjects, useUsers, type IssueFilters, type Layout, type Project } from '../api';
import { Spinner, cx } from '../ui';
import { openCreateIssue, type IssueDefaults } from '../components/CreateIssueModal';
import { DEFAULT_DISPLAY, canEditProject, usePeek, type DisplayProps } from '../components/layouts/shared';
import { DisplayMenu, FilterChips, FiltersMenu } from '../components/layouts/FilterBar';
import { EpicStrip } from '../components/layouts/EpicStrip';
import { ListLayout } from '../components/layouts/ListLayout';
import { BoardLayout } from '../components/layouts/BoardLayout';
import { SpreadsheetLayout } from '../components/layouts/SpreadsheetLayout';
import { CalendarLayout } from '../components/layouts/CalendarLayout';
import { TimelineLayout } from '../components/layouts/TimelineLayout';
import { ProjectIcon, boardBackgroundStyle } from '../components/appearance';

export interface IssuesExplorerProps {
  projectKey?: string;
  /** Filters that are always applied and cannot be removed (e.g. the sprint on a sprint page). */
  baseFilters?: IssueFilters;
  extraQuery?: Record<string, string>;
  /** Key for persisting this screen's filters/layout/display in localStorage. */
  storageKey: string;
  title?: ReactNode;
  headerExtra?: ReactNode;
  layouts?: Layout[];
  defaultLayout?: Layout;
  createDefaults?: IssueDefaults;
  /** Aggregated board: show the issues of these projects together, with a per-project legend. */
  sources?: Project[];
  /** Board background ('preset:…' | 'color:…' | 'image:…'); defaults to the project's. */
  background?: string | null;
  /** Rendered under the filter chips, e.g. a sprint status alert. */
  banner?: ReactNode;
  /** Tooltips of the layout switcher's icons where they differ from the layout names (e.g. List = "Backlog"). */
  layoutTitles?: Partial<Record<Layout, string>>;
}

const ALL_LAYOUTS: { id: Layout; label: string; icon: ReactNode }[] = [
  { id: 'list', label: 'List', icon: <List className="size-4" /> },
  { id: 'board', label: 'Board', icon: <Kanban className="size-4" /> },
  { id: 'spreadsheet', label: 'Spreadsheet', icon: <Table className="size-4" /> },
  { id: 'calendar', label: 'Calendar', icon: <CalendarDays className="size-4" /> },
  { id: 'timeline', label: 'Timeline', icon: <ChartNoAxesGantt className="size-4" /> },
];

/**
 * The layout icons next to the search box. Exported so pages that stand in for a layout (the project Issues page's
 * List is the sprints & backlog view) show the same switcher in their own header.
 */
export function LayoutSwitch({ layout, onChange, allowed, titles }: { layout: Layout; onChange: (l: Layout) => void; allowed?: Layout[]; titles?: Partial<Record<Layout, string>> }) {
  return (
    // h-7 = same height as the search box and the Filters / Display buttons.
    <div className="flex h-7 items-center rounded-md border border-zinc-200 p-0.5 dark:border-zinc-700">
      {ALL_LAYOUTS.filter((l) => !allowed || allowed.includes(l.id)).map((l) => (
        <button key={l.id} title={titles?.[l.id] ?? l.label} onClick={() => onChange(l.id)} className={cx('rounded p-[3px]', layout === l.id ? 'bg-zinc-200 text-zinc-900 dark:bg-zinc-700 dark:text-white' : 'text-zinc-500 hover:text-zinc-800')}>
          {l.icon}
        </button>
      ))}
    </div>
  );
}

/**
 * The layout an explorer screen opens in (the `layout` URL parameter, else the one remembered for `storageKey`, else
 * List), and a setter that changes and remembers it the way the explorer's own switcher does.
 */
export function useExplorerLayout(storageKey: string): [Layout, (l: Layout) => void] {
  const [params, setParams] = useSearchParams();
  const store = `tl-explorer:${storageKey}`;
  const raw = (params.get('layout') as Layout) || readStore<{ layout?: Layout }>(store)?.layout;
  const layout = ALL_LAYOUTS.some((l) => l.id === raw) ? raw! : 'list';
  const set = (l: Layout) => {
    // Keep the remembered filters; without any, the explorer falls back to its defaults.
    writeStore(store, { ...readStore<object>(store), layout: l });
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set('layout', l);
        return p;
      },
      { replace: true },
    );
  };
  return [layout, set];
}

const encode = (f: IssueFilters) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(f))));
const decode = (s: string): IssueFilters | null => {
  try {
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
};
const readStore = <T,>(key: string): T | null => {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
};
const writeStore = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
};

/** The Plane-style issues screen: filters, display options, and five layouts. */
export function IssuesExplorer({ projectKey, baseFilters = {}, extraQuery: baseExtra = {}, storageKey, title, headerExtra, layouts, defaultLayout, createDefaults, sources, background, banner, layoutTitles }: IssuesExplorerProps) {
  const [params, setParams] = useSearchParams();
  const allowed = layouts ?? ALL_LAYOUTS.map((l) => l.id);
  const stored = readStore<{ filters: IssueFilters; layout: Layout }>(`tl-explorer:${storageKey}`);
  const userFilters: IssueFilters = { ...((params.get('f') && decode(params.get('f')!)) || stored?.filters || { groupBy: 'state' }) };
  // Drop the old module-based epic filter from stored/linked filters; epics are now epic-type parent issues.
  delete (userFilters as IssueFilters & { module?: string }).module;
  const rawLayout = (params.get('layout') as Layout) || stored?.layout || defaultLayout || allowed[0];
  const layout = allowed.includes(rawLayout) ? rawLayout : allowed[0];
  const [display, setDisplayState] = useState<DisplayProps>(() => ({ ...DEFAULT_DISPLAY, ...readStore<DisplayProps>(`tl-display:${storageKey}`) }));
  const setDisplay = (d: DisplayProps) => {
    setDisplayState(d);
    writeStore(`tl-display:${storageKey}`, d);
  };

  const { data: project } = useProject(projectKey);
  const { data: users = [] } = useUsers();
  const me = useMe().data?.user;
  const openPeek = usePeek();
  const sourceKeys = sources?.map((p) => p.key) ?? [];
  const sourceDetails = useProjectDetails(sourceKeys);
  // Cross-project screens (My issues): every visible, live, non-aggregated project.
  const { data: allProjects = [] } = useProjects();
  const pickable = projectKey ? [] : (sources ?? allProjects.filter((p) => !p.archived && !p.source_project_ids?.length));
  const pickableDetails = useProjectDetails(sources ? [] : pickable.map((p) => p.key));
  const filterScope = { project, projects: pickable, details: [...(sources ? sourceDetails : pickableDetails).values()], users, me };
  const [hiddenSources, setHiddenSources] = useState<string[]>(() => readStore<string[]>(`tl-sources:${storageKey}`) ?? []);
  const toggleSource = (k: string) => {
    const next = hiddenSources.includes(k) ? hiddenSources.filter((x) => x !== k) : [...hiddenSources, k];
    setHiddenSources(next);
    writeStore(`tl-sources:${storageKey}`, next);
  };
  const locked = Object.keys(baseFilters) as (keyof IssueFilters)[];
  const filters: IssueFilters = { ...userFilters, ...baseFilters };
  const pickedSources = sourceKeys.filter((k) => filters.project?.includes(k));
  const extraQuery = sources ? { ...baseExtra, project: (pickedSources.length ? pickedSources : sourceKeys).join(',') } : baseExtra;

  const update = useCallback(
    (next: { filters?: IssueFilters; layout?: Layout }) => {
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          const f = next.filters ?? userFilters;
          const l = next.layout ?? layout;
          // Locked keys are re-applied from props; don't persist them.
          const persist = Object.fromEntries(Object.entries(f).filter(([k, v]) => !locked.includes(k as keyof IssueFilters) && v !== undefined && !(Array.isArray(v) && !v.length)));
          p.set('f', encode(persist));
          p.set('layout', l);
          p.delete('view'); // legacy saved-view links
          writeStore(`tl-explorer:${storageKey}`, { filters: persist, layout: l });
          return p;
        },
        { replace: true },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setParams, storageKey, layout, JSON.stringify(userFilters), locked.join()],
  );

  // Search box (debounced into filters.q).
  const [q, setQ] = useState(filters.q ?? '');
  useEffect(() => {
    const t = setTimeout(() => {
      if ((filters.q ?? '') !== q) update({ filters: { ...userFilters, q: q || undefined } });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const onRangeChange = useCallback((from: string, to: string) => setRange((r) => (r?.from === from && r?.to === to ? r : { from, to })), []);
  const extra = layout === 'calendar' && range ? { ...extraQuery, from: range.from, to: range.to } : extraQuery;
  const { data: allIssues = [], isLoading } = useIssues(projectKey, filters, extra, (layout !== 'calendar' || !!range) && (!sources || sourceKeys.length > 0));
  /**
   * Project screens (and aggregated boards) can show the epics as a strip above the issues instead of as issues.
   * Not on an epic's own page (parent locked), and not across all projects, where there would be too many.
   */
  const epicsAvailable = (!!projectKey || !!sources) && !locked.includes('parent') && !locked.includes('epic');
  const epicStrip = epicsAvailable && filters.showEpics !== false;
  const issues = allIssues.filter((i) => !(sources && hiddenSources.includes(i.project_key)) && !(epicStrip && i.type?.is_epic));
  const epicType = project?.types.find((t) => t.is_epic);

  const boardBg = boardBackgroundStyle(background !== undefined ? background : project?.background);
  const canCreate = projectKey ? canEditProject(project) : true;
  const layoutProps = { issues, projectKey, project, filters, display, createDefaults, openPeek, users, sources: sources ? sourceDetails : undefined, storageKey };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <div className="flex min-w-0 items-center gap-2 text-[14px] font-medium">
          {title}
          <span className="text-xs font-normal text-zinc-400">{isLoading ? '' : issues.length}</span>
        </div>
        {sources && <SourceLegend sources={sources} counts={countBy(allIssues.map((i) => i.project_key))} hidden={hiddenSources} onToggle={toggleSource} />}
        {headerExtra}
        <div className="ml-auto flex items-center gap-1.5">
          <div className="relative hidden md:block">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="h-7 w-40 rounded-md border border-zinc-200 bg-transparent pl-7 pr-2 text-xs outline-none focus:border-brand-500 dark:border-zinc-700" />
          </div>
          <LayoutSwitch layout={layout} onChange={(l) => update({ layout: l })} allowed={allowed} titles={layoutTitles} />
          <FiltersMenu filters={filters} locked={locked} onChange={(f) => update({ filters: f })} scope={filterScope} />
          <DisplayMenu filters={filters} onChange={(f) => update({ filters: f })} display={display} onDisplay={setDisplay} hasProject={!!project} layout={layout} hasEpics={epicsAvailable} />
        </div>
      </header>
      <FilterChips filters={filters} locked={locked} onChange={(f) => update({ filters: f })} scope={filterScope} />
      {epicStrip && (
        <EpicStrip
          projectKeys={projectKey ? [projectKey] : sourceKeys}
          filters={filters}
          onChange={(f) => update({ filters: f })}
          onOpen={openPeek}
          onCreate={projectKey && canCreate && epicType ? () => openCreateIssue({ projectKey, type_id: epicType.id }) : undefined}
        />
      )}
      {banner}
      <div
        className={cx('min-h-0 flex-1', layout === 'list' ? 'overflow-y-auto scrollbar-thin' : 'overflow-hidden')}
        style={layout === 'board' ? boardBg : undefined}
        data-board-bg={layout === 'board' && boardBg ? '' : undefined}
      >
        {isLoading ? (
          <div className="flex justify-center py-16">
            <Spinner className="size-5" />
          </div>
        ) : layout === 'board' ? (
          <BoardLayout {...layoutProps} />
        ) : layout === 'spreadsheet' ? (
          <SpreadsheetLayout {...layoutProps} />
        ) : layout === 'calendar' ? (
          <CalendarLayout {...layoutProps} onRangeChange={onRangeChange} />
        ) : layout === 'timeline' ? (
          <TimelineLayout {...layoutProps} />
        ) : (
          <ListLayout {...layoutProps} />
        )}
      </div>
    </div>
  );
}

export const countBy = (keys: string[]) => keys.reduce<Record<string, number>>((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {});

/**
 * Project toggles of an aggregated board, in its header (Sprint board, Issues, Backlog look the same): a badge per
 * project with its icon, key and issue count. Click to show or hide that project.
 */
export function SourceLegend({ sources, counts, hidden, onToggle, countLabel = 'issues' }: { sources: Project[]; counts: Record<string, number>; hidden: string[]; onToggle: (key: string) => void; /** What the count is, for the tooltip ("in backlog"). */ countLabel?: string }) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Projects">
      {sources.map((p) => {
        const off = hidden.includes(p.key);
        return (
          <button
            key={p.id}
            type="button"
            aria-pressed={!off}
            onClick={() => onToggle(p.key)}
            title={`${off ? 'Show' : 'Hide'} ${p.name} · ${counts[p.key] ?? 0} ${countLabel}`}
            className={cx('flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-1.5 text-xs font-normal transition', off ? 'border-dashed border-zinc-300 text-zinc-400 dark:border-zinc-700' : 'border-zinc-200 bg-white text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200')}
          >
            <span className={cx(off && 'opacity-50 grayscale')}><ProjectIcon project={p} size={14} /></span>
            <span className={cx('font-medium', off && 'line-through')}>{p.key}</span>
            <span className="tabular-nums text-zinc-400">{counts[p.key] ?? 0}</span>
          </button>
        );
      })}
    </div>
  );
}

export type { Layout };
