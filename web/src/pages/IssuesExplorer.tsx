import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarDays, ChartNoAxesGantt, Kanban, List, Plus, Search, Table } from 'lucide-react';
import { useIssues, useMe, useProject, useProjectDetails, useProjects, useUsers, type IssueFilters, type Layout, type Project } from '../api';
import { Button, Spinner, cx } from '../ui';
import { openCreateIssue, type IssueDefaults } from '../components/CreateIssueModal';
import { DEFAULT_DISPLAY, canEditProject, usePeek, type DisplayProps } from '../components/layouts/shared';
import { DisplayMenu, FilterChips, FiltersMenu } from '../components/layouts/FilterBar';
import { ListLayout } from '../components/layouts/ListLayout';
import { BoardLayout } from '../components/layouts/BoardLayout';
import { SpreadsheetLayout } from '../components/layouts/SpreadsheetLayout';
import { CalendarLayout } from '../components/layouts/CalendarLayout';
import { TimelineLayout } from '../components/layouts/TimelineLayout';
import { boardBackgroundStyle } from '../components/appearance';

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
}

const ALL_LAYOUTS: { id: Layout; label: string; icon: ReactNode }[] = [
  { id: 'list', label: 'List', icon: <List className="size-4" /> },
  { id: 'board', label: 'Board', icon: <Kanban className="size-4" /> },
  { id: 'spreadsheet', label: 'Spreadsheet', icon: <Table className="size-4" /> },
  { id: 'calendar', label: 'Calendar', icon: <CalendarDays className="size-4" /> },
  { id: 'timeline', label: 'Timeline', icon: <ChartNoAxesGantt className="size-4" /> },
];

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
export function IssuesExplorer({ projectKey, baseFilters = {}, extraQuery: baseExtra = {}, storageKey, title, headerExtra, layouts, defaultLayout, createDefaults, sources, background, banner }: IssuesExplorerProps) {
  const [params, setParams] = useSearchParams();
  const allowed = layouts ?? ALL_LAYOUTS.map((l) => l.id);
  const stored = readStore<{ filters: IssueFilters; layout: Layout }>(`tl-explorer:${storageKey}`);
  const userFilters: IssueFilters = { ...((params.get('f') && decode(params.get('f')!)) || stored?.filters || { groupBy: 'state' }) };
  // Legacy single-epic filter → the multi-select `epic` filter.
  if (userFilters.module && !baseFilters.module) {
    userFilters.epic = [...new Set([...(userFilters.epic ?? []), userFilters.module])];
    delete userFilters.module;
  }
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
  const issues = sources && hiddenSources.length ? allIssues.filter((i) => !hiddenSources.includes(i.project_key)) : allIssues;

  const boardBg = boardBackgroundStyle(background !== undefined ? background : project?.background);
  const canCreate = projectKey ? canEditProject(project) : true;
  const layoutProps = { issues, projectKey, project, filters, display, createDefaults, openPeek, users, sources: sources ? sourceDetails : undefined };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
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
          <div className="flex rounded-md border border-zinc-200 p-0.5 dark:border-zinc-700">
            {ALL_LAYOUTS.filter((l) => allowed.includes(l.id)).map((l) => (
              <button key={l.id} title={l.label} onClick={() => update({ layout: l.id })} className={cx('rounded p-1', layout === l.id ? 'bg-zinc-200 text-zinc-900 dark:bg-zinc-700 dark:text-white' : 'text-zinc-500 hover:text-zinc-800')}>
                {l.icon}
              </button>
            ))}
          </div>
          <FiltersMenu filters={filters} locked={locked} onChange={(f) => update({ filters: f })} scope={filterScope} />
          <DisplayMenu filters={filters} onChange={(f) => update({ filters: f })} display={display} onDisplay={setDisplay} hasProject={!!project} layout={layout} />
          {canCreate && (
            <Button size="sm" variant="primary" onClick={() => openCreateIssue({ projectKey, ...createDefaults })}>
              <Plus className="size-3.5" /> New issue
            </Button>
          )}
        </div>
      </header>
      <FilterChips filters={filters} locked={locked} onChange={(f) => update({ filters: f })} scope={filterScope} />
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

const countBy = (keys: string[]) => keys.reduce<Record<string, number>>((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {});

/** Chips for an aggregated board's projects: colour, key and issue count; click to show/hide a project. */
function SourceLegend({ sources, counts, hidden, onToggle }: { sources: Project[]; counts: Record<string, number>; hidden: string[]; onToggle: (key: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      {sources.map((p, i) => {
        const off = hidden.includes(p.key);
        return (
          <span key={p.id} className="flex items-center gap-1">
            {i > 0 && <span className="text-xs text-zinc-300 dark:text-zinc-600">+</span>}
            <button
              onClick={() => onToggle(p.key)}
              title={`${off ? 'Show' : 'Hide'} ${p.name}`}
              className={cx('flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-xs transition', off ? 'border-dashed border-zinc-300 text-zinc-400 dark:border-zinc-700' : 'border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-900')}
            >
              <span className="h-3 w-1 rounded-full" style={{ background: off ? 'currentColor' : p.color }} />
              <span className={cx('font-medium', off && 'line-through')}>{p.name}</span>
              <span className="text-zinc-400">{counts[p.key] ?? 0}</span>
            </button>
          </span>
        );
      })}
    </div>
  );
}

export type { Layout };
