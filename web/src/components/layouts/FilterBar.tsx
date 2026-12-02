import { useState, type ReactNode } from 'react';
import { CalendarCheck, CalendarClock, ChevronLeft, ChevronRight, CircleDot, Filter, FolderKanban, Gauge, Zap, RefreshCcw, SlidersHorizontal, Tag, User as UserIcon, X } from 'lucide-react';
import { useEpicsOf, type IssueFilters, type Project, type ProjectDetail, type StateCategory, type User } from '../../api';
import { Avatar, ESTIMATE_SCALES, Popover, PRIORITIES, PRIORITY_LABEL, PriorityIcon, SelectMenu, StateIcon, Toggle, TypeIcon, cx, fmtDate, type Option } from '../../ui';
import { DEFAULT_DISPLAY, DISPLAY_LABELS, type DisplayProps, type GroupBy } from './shared';

const CATEGORIES: { value: StateCategory; label: string }[] = [
  { value: 'backlog', label: 'Backlog' },
  { value: 'unstarted', label: 'Unstarted' },
  { value: 'started', label: 'Started' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

type FilterKey = 'project' | 'state' | 'status' | 'category' | 'assignee' | 'label' | 'labelName' | 'type' | 'priority' | 'cycle' | 'epic' | 'points' | 'closed' | 'updated';
interface FilterDef {
  label: string;
  icon: ReactNode;
  /** select: pick from options (multi or single); date: presets plus a custom range. */
  kind: 'select' | 'date';
  multi: boolean;
  options: Option[];
}

const DATE_PRESETS: Option[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
];

/** Human label for a date-filter value (preset or custom 'from..to' range). */
function dateValueLabel(v: string, options: Option[]) {
  const preset = options.find((o) => o.value === v);
  if (preset) return preset.label;
  const [a, b] = v.split('..');
  if (a && b) return a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`;
  if (a) return `since ${fmtDate(a)}`;
  if (b) return `until ${fmtDate(b)}`;
  return v;
}

const uniqBy = <T,>(xs: T[], key: (x: T) => string) => {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)));
};

export interface FilterScope {
  /** The single project of this screen, if any. */
  project?: ProjectDetail;
  /** Cross-project screens: the projects the user can narrow down to. */
  projects?: Project[];
  /** Details of every project whose issues can appear (for status/label/epic/points options). */
  details: ProjectDetail[];
  users: User[];
  me?: User | null;
}

/** Option lists for each filter property, resolved from project metadata and users. */
function useFilterOptions({ project, projects, details, users, me }: FilterScope) {
  const scope = project ? [project] : details;
  const epics = useEpicsOf(scope.map((p) => p.key));
  const opts: Partial<Record<FilterKey, FilterDef>> = {};
  const sel = (label: string, icon: ReactNode, options: Option[], multi = true): FilterDef => ({ label, icon, kind: 'select', multi, options });

  if (!project && projects && projects.length > 1)
    opts.project = sel('Project', <FolderKanban className="size-4 text-zinc-500" />, projects.map((p) => ({ value: p.key, label: p.name, hint: p.key, icon: <span className="h-3 w-1 rounded-full" style={{ background: p.color }} /> })));
  if (project) opts.state = sel('Status', <CircleDot className="size-4 text-zinc-500" />, project.states.map((s) => ({ value: s.id, label: s.name, icon: <StateIcon category={s.category} color={s.color} /> })));
  else if (scope.length)
    opts.status = sel(
      'Status',
      <CircleDot className="size-4 text-zinc-500" />,
      uniqBy(
        [...scope.flatMap((p) => p.states)].sort((a, b) => CATEGORIES.findIndex((c) => c.value === a.category) - CATEGORIES.findIndex((c) => c.value === b.category) || a.position - b.position),
        (s) => s.name.toLowerCase(),
      ).map((s) => ({ value: s.name, label: s.name, icon: <StateIcon category={s.category} color={s.color} /> })),
    );
  opts.category = sel('Status group', <CircleDot className="size-4 text-zinc-500" />, CATEGORIES.map((c) => ({ ...c, icon: <StateIcon category={c.value} color="#71717a" /> })));
  opts.priority = sel('Priority', <PriorityIcon priority="high" />, PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> })));
  opts.assignee = sel('Assignee', <UserIcon className="size-4 text-zinc-500" />, [
    ...(me ? [{ value: 'me', label: 'Me', icon: <Avatar user={me} size={16} /> }] : []),
    { value: 'none', label: 'Unassigned', icon: <Avatar user={null} size={16} /> },
    ...users.filter((u) => u.active || u.is_bot).map((u) => ({ value: u.id, label: u.name, icon: <Avatar user={u} size={16} /> })),
  ]);
  if (project) opts.label = sel('Labels', <Tag className="size-4 text-zinc-500" />, project.labels.map((l) => ({ value: l.id, label: l.name, icon: <span className="size-2.5 rounded-full" style={{ background: l.color }} /> })));
  else if (scope.length)
    opts.labelName = sel(
      'Labels',
      <Tag className="size-4 text-zinc-500" />,
      uniqBy(scope.flatMap((p) => p.labels), (l) => l.name.toLowerCase())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((l) => ({ value: l.name, label: l.name, icon: <span className="size-2.5 rounded-full" style={{ background: l.color }} /> })),
    );
  if (project) opts.type = sel('Type', <TypeIcon type={project.types[0]} />, project.types.map((t) => ({ value: t.id, label: t.name, icon: <TypeIcon type={t} /> })));
  opts.cycle = sel(
    'Sprint',
    <RefreshCcw className="size-4 text-zinc-500" />,
    [{ value: 'active', label: 'Active sprint' }, { value: 'none', label: 'No sprint' }, ...(project ? project.cycles.map((c) => ({ value: c.id, label: c.name, hint: c.status })) : [])],
    false,
  );
  if (scope.length)
    opts.epic = sel('Epic', <Zap className="size-4 text-zinc-500" />, [
      { value: 'none', label: 'No epic' },
      ...epics.map((e) => ({ value: e.id, label: e.title, hint: e.key })),
    ]);
  const scales = [...new Set((scope.length ? scope : [{ estimate_scale: 'fibonacci' }]).map((p) => p.estimate_scale))];
  const points = uniqBy(scales.flatMap((sc) => ESTIMATE_SCALES[sc] ?? []), (e) => String(e.value)).sort((a, b) => a.value - b.value);
  opts.points = sel('Story points', <Gauge className="size-4 text-zinc-500" />, [
    { value: 'none', label: 'Not estimated' },
    ...points.map((e) => ({ value: String(e.value), label: scales.length === 1 ? e.label : String(e.value) })),
  ]);
  opts.closed = { label: 'Closed date', icon: <CalendarCheck className="size-4 text-zinc-500" />, kind: 'date', multi: false, options: [...DATE_PRESETS, { value: 'none', label: 'Not closed' }] };
  opts.updated = { label: 'Updated date', icon: <CalendarClock className="size-4 text-zinc-500" />, kind: 'date', multi: false, options: DATE_PRESETS };
  return opts;
}

/** Everything but the display settings and the locked keys. */
function clearedFilters(filters: IssueFilters, locked: (keyof IssueFilters)[]): IssueFilters {
  const next: IssueFilters = { groupBy: filters.groupBy, orderBy: filters.orderBy, showSubIssues: filters.showSubIssues, showEpics: filters.showEpics };
  for (const k of locked) (next as any)[k] = filters[k];
  return next;
}

/**
 * Options plus an entry for every selected value that no longer exists (a deleted label, state, …),
 * so a stale filter stays visible and can be deselected instead of trapping the user.
 */
function withStale(options: Option[], selected: string[]): Option[] {
  const stale = selected.filter((v) => !options.some((o) => o.value === v));
  return stale.length ? [...options, ...stale.map((v) => ({ value: v, label: `${v} (deleted)`, icon: <Tag className="size-3.5 text-zinc-400" /> }))] : options;
}

/** Keys hidden from the menu: locked ones, and those made redundant by a locked key. */
function hiddenKeys(locked: (keyof IssueFilters)[]): string[] {
  const out: string[] = [...locked];
  if (locked.includes('parent')) out.push('epic');
  if (locked.includes('state')) out.push('status');
  return out;
}

/** Presets plus a custom from/to range for a date filter. */
function DateFilterSection({ def, value, onChange }: { def: FilterDef; value: string | undefined; onChange: (v: string | undefined) => void }) {
  const custom = value && value.includes('..') ? value.split('..') : ['', ''];
  const [from, setFrom] = useState(custom[0]);
  const [to, setTo] = useState(custom[1]);
  return (
    <div>
      <SelectMenu options={def.options} value={value && !value.includes('..') ? value : null} onChange={(v) => onChange(value === v ? undefined : v)} />
      <div className="mt-1 space-y-1.5 border-t border-zinc-100 px-1 pt-2 dark:border-zinc-800">
        <div className="text-xs font-medium text-zinc-500">Custom range</div>
        <div className="flex items-center gap-1">
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="h-7 min-w-0 flex-1 rounded-md border border-zinc-200 bg-transparent px-1.5 text-xs outline-none focus:border-brand-500 dark:border-zinc-700" />
          <span className="text-xs text-zinc-400">–</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="h-7 min-w-0 flex-1 rounded-md border border-zinc-200 bg-transparent px-1.5 text-xs outline-none focus:border-brand-500 dark:border-zinc-700" />
        </div>
        <button
          disabled={!from && !to}
          onClick={() => onChange(`${from}..${to}`)}
          className="h-7 w-full rounded-md bg-brand-600 text-xs text-white hover:bg-brand-700 disabled:opacity-40"
        >
          Apply range
        </button>
      </div>
    </div>
  );
}

export function FiltersMenu({ filters, locked, onChange, scope }: { filters: IssueFilters; locked: (keyof IssueFilters)[]; onChange: (f: IssueFilters) => void; scope: FilterScope }) {
  const opts = useFilterOptions(scope);
  const [section, setSection] = useState<FilterKey | null>(null);
  const [open, setOpen] = useState(false);
  const hidden = hiddenKeys(locked);
  const keys = (Object.keys(opts) as FilterKey[]).filter((k) => !hidden.includes(k));
  const count = keys.filter((k) => (Array.isArray(filters[k]) ? (filters[k] as string[]).length : !!filters[k])).length;
  const def = section ? opts[section] : undefined;
  return (
    <Popover
      width={280}
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setSection(null);
      }}
      trigger={({ toggle }) => (
        <button onClick={toggle} className={cx('inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs', count ? 'border-brand-500 text-brand-600' : 'border-zinc-200 dark:border-zinc-700')}>
          <Filter className="size-3.5" /> Filters{count ? ` · ${count}` : ''}
        </button>
      )}
    >
      {section && def ? (
        <div>
          <button onClick={() => setSection(null)} className="mb-1 flex items-center gap-1 px-1 py-1 text-xs text-zinc-500 hover:text-zinc-800">
            <ChevronLeft className="size-3.5" /> {def.label}
          </button>
          {def.kind === 'date' ? (
            <DateFilterSection key={section} def={def} value={filters[section] as string | undefined} onChange={(v) => onChange({ ...filters, [section]: v })} />
          ) : (
            <SelectMenu
              multi={def.multi}
              options={withStale(def.options, Array.isArray(filters[section]) ? (filters[section] as string[]) : filters[section] ? [filters[section] as string] : [])}
              value={(filters[section] as any) ?? (def.multi ? [] : null)}
              onChange={(v) => onChange({ ...filters, [section]: def.multi ? v : filters[section] === v ? undefined : v })}
            />
          )}
        </div>
      ) : (
        <div>
          {keys.map((k) => {
            const v = filters[k];
            const n = Array.isArray(v) ? v.length : v ? 1 : 0;
            return (
              <button key={k} onClick={() => setSection(k)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                {opts[k]!.icon}
                <span className="flex-1">{opts[k]!.label}</span>
                {n > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] text-white">{n}</span>}
                <ChevronRight className="size-3.5 text-zinc-400" />
              </button>
            );
          })}
          {count > 0 && (
            <div className="mt-1 border-t border-zinc-100 pt-1 dark:border-zinc-800">
              <button
                onClick={() => {
                  onChange(clearedFilters(filters, locked));
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <X className="size-4 text-zinc-500" />
                <span className="flex-1">Clear all filters</span>
              </button>
            </div>
          )}
        </div>
      )}
    </Popover>
  );
}

/** Removable chips summarising the active (non-locked) filters. */
export function FilterChips({ filters, locked, onChange, scope }: { filters: IssueFilters; locked: (keyof IssueFilters)[]; onChange: (f: IssueFilters) => void; scope: FilterScope }) {
  const opts = useFilterOptions(scope);
  const hidden = hiddenKeys(locked);
  const chips: ReactNode[] = [];
  for (const k of Object.keys(opts) as FilterKey[]) {
    if (hidden.includes(k)) continue;
    const v = filters[k];
    const vals = Array.isArray(v) ? v : v ? [v] : [];
    if (!vals.length) continue;
    const def = opts[k]!;
    const names = vals.map((x) => (def.kind === 'date' ? dateValueLabel(x, def.options) : (def.options.find((o) => o.value === x)?.label ?? `${x} (deleted)`)));
    chips.push(
      <span key={k} className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900">
        <span className="text-zinc-500">{opts[k]!.label}:</span>
        <span className="max-w-[240px] truncate">{names.join(', ')}</span>
        <button onClick={() => onChange({ ...filters, [k]: undefined })} className="text-zinc-400 hover:text-zinc-700">
          <X className="size-3" />
        </button>
      </span>,
    );
  }
  if (filters.q && !locked.includes('q'))
    chips.push(
      <span key="q" className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900">
        <span className="text-zinc-500">Text:</span> “{filters.q}”
        <button onClick={() => onChange({ ...filters, q: undefined })} className="text-zinc-400 hover:text-zinc-700">
          <X className="size-3" />
        </button>
      </span>,
    );
  if (!chips.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-100 px-4 py-2 dark:border-zinc-800">
      {chips}
      <button onClick={() => onChange(clearedFilters(filters, locked))} className="text-xs text-zinc-500 hover:underline">Clear all</button>
    </div>
  );
}

const GROUP_OPTIONS: { value: GroupBy; label: string; needsProject?: boolean }[] = [
  { value: 'state', label: 'State' },
  { value: 'priority', label: 'Priority' },
  { value: 'assignee', label: 'Assignee' },
  { value: 'type', label: 'Type' },
  { value: 'cycle', label: 'Sprint' },
  { value: 'label', label: 'Labels', needsProject: true },
  { value: 'none', label: 'None' },
];
const ORDER_OPTIONS: { value: NonNullable<IssueFilters['orderBy']>; label: string }[] = [
  { value: 'position', label: 'Manual' },
  { value: 'priority', label: 'Priority' },
  { value: 'updated', label: 'Last updated' },
  { value: 'created', label: 'Last created' },
];

/** `properties` limits the display-property toggles to those the calling view can actually show. */
export function DisplayMenu({ filters, onChange, display, onDisplay, hasProject, layout, hasEpics, properties }: { filters: IssueFilters; onChange: (f: IssueFilters) => void; display: DisplayProps; onDisplay: (d: DisplayProps) => void; hasProject: boolean; layout: string; hasEpics?: boolean; properties?: (keyof DisplayProps)[] }) {
  const seg = <T extends string>(items: { value: T; label: string; needsProject?: boolean }[], value: T, set: (v: T) => void) => (
    <div className="flex flex-wrap gap-1">
      {items
        .filter((i) => hasProject || !i.needsProject)
        .map((i) => (
          <button key={i.value} onClick={() => set(i.value)} className={cx('rounded-md border px-2 py-0.5 text-xs', value === i.value ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-600/15 dark:text-brand-100' : 'border-zinc-200 dark:border-zinc-700')}>
            {i.label}
          </button>
        ))}
    </div>
  );
  return (
    <Popover
      width={300}
      align="end"
      trigger={({ toggle }) => (
        <button onClick={toggle} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zinc-200 px-2 text-xs dark:border-zinc-700">
          <SlidersHorizontal className="size-3.5" /> Display
        </button>
      )}
    >
      <div className="space-y-3 p-2 text-sm">
        {(layout === 'list' || layout === 'board') && (
          <div className="space-y-1">
            <div className="text-xs font-medium text-zinc-500">{layout === 'board' ? 'Columns' : 'Group by'}</div>
            {seg(layout === 'board' ? GROUP_OPTIONS.filter((g) => g.value !== 'none') : GROUP_OPTIONS, filters.groupBy ?? 'state', (v) => onChange({ ...filters, groupBy: v }))}
          </div>
        )}
        <div className="space-y-1">
          <div className="text-xs font-medium text-zinc-500">Order by</div>
          {seg(ORDER_OPTIONS, filters.orderBy ?? 'position', (v) => onChange({ ...filters, orderBy: v }))}
        </div>
        <Toggle checked={filters.showSubIssues !== false} onChange={(v) => onChange({ ...filters, showSubIssues: v })} label="Show sub-issues" />
        {hasEpics && (
          <div>
            <Toggle checked={filters.showEpics !== false} onChange={(v) => onChange({ ...filters, showEpics: v })} label="Epics" />
            <div className="mt-0.5 text-xs text-zinc-500">{filters.showEpics !== false ? 'Shown as a row above the issues, not as issues.' : 'Listed among the issues.'}</div>
          </div>
        )}
        <div className="space-y-1">
          <div className="text-xs font-medium text-zinc-500">Display properties</div>
          <div className="flex flex-wrap gap-1">
            {(properties ?? (Object.keys(DEFAULT_DISPLAY) as (keyof DisplayProps)[])).map((k) => (
              <button key={k} onClick={() => onDisplay({ ...display, [k]: !display[k] })} className={cx('rounded-md border px-2 py-0.5 text-xs', display[k] ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-600/15 dark:text-brand-100' : 'border-zinc-200 text-zinc-500 dark:border-zinc-700')}>
                {DISPLAY_LABELS[k]}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Popover>
  );
}
