import { useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ClipboardCheck, Download } from '../icons';
import { api, useProjects, useUserMap, type Issue, type Label, type User } from '../api';
import { Avatar, Empty, LabelChip, Spinner, StateIcon, Toggle, cx } from '../ui';

type Period = 'day' | 'week' | 'month';
const PERIODS: { value: Period; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
];
const NO_LABEL = '__none__';
const NO_ASSIGNEE = '__none__';

interface ReportData {
  from: string;
  to: string;
  issues: Issue[];
  labels: Pick<Label, 'id' | 'name' | 'color'>[];
}

// ---------- local-date helpers (weeks start on Monday, like Analytics) ----------
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s: string | null): Date | null => {
  const m = s && /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3] ?? 1));
  return Number.isNaN(d.getTime()) ? null : d;
};
const startOf = (p: Period, d: Date) =>
  p === 'month' ? new Date(d.getFullYear(), d.getMonth(), 1) : p === 'week' ? new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)) : new Date(d.getFullYear(), d.getMonth(), d.getDate());
const shift = (p: Period, d: Date, n: number) =>
  p === 'month' ? new Date(d.getFullYear(), d.getMonth() + n, 1) : new Date(d.getFullYear(), d.getMonth(), d.getDate() + n * (p === 'week' ? 7 : 1));

function rangeTitle(p: Period, from: Date, to: Date) {
  const year = from.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined;
  if (p === 'day') return from.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year });
  if (p === 'month') return from.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const last = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 1);
  const f = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${f(from)} – ${f(last)}, ${last.getFullYear()}`;
}

const fmtPts = (n: number) => (Math.round(n * 10) / 10).toLocaleString();
const isDone = (i: Issue) => i.state.category === 'completed';
const pts = (list: Issue[]) => list.reduce((a, i) => a + (isDone(i) ? (i.estimate ?? 0) : 0), 0);

const segBtn = (on: boolean) =>
  cx('h-7 px-2.5 text-xs font-medium first:rounded-l-md last:rounded-r-md', on ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900' : 'bg-white text-zinc-600 hover:bg-zinc-50 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800');
const ctlCls = 'h-7 rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900';

export function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const period = (PERIODS.some((p) => p.value === params.get('period')) ? params.get('period') : 'week') as Period;
  const anchor = startOf(period, parseYmd(params.get('date')) ?? new Date());
  const from = anchor;
  const to = shift(period, anchor, 1);
  const project = params.get('project') ?? '';
  const withCancelled = params.get('cancelled') !== 'false';
  const labelFilter = params.get('label');
  const assigneeFilter = params.get('assignee');

  const set = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v == null || v === '' ? n.delete(k) : n.set(k, v);
    setParams(n, { replace: true });
  };

  const { data: projects = [] } = useProjects();
  const users = useUserMap();
  const qs = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  if (project) qs.set('project', project);
  if (!withCancelled) qs.set('cancelled', 'false');
  const { data, isLoading } = useQuery({ queryKey: ['report-completed', qs.toString()], queryFn: () => api<ReportData>(`/api/reports/completed?${qs}`) });

  const issues = data?.issues ?? [];
  // Labels are per project; across projects, same-named labels are reported together.
  const labelById = useMemo(() => new Map((data?.labels ?? []).map((l) => [l.id, l])), [data]);
  const labelKeys = (i: Issue) => {
    const ks = [...new Set(i.label_ids.map((id) => labelById.get(id)?.name.toLowerCase()).filter((x): x is string => !!x))];
    return ks.length ? ks : [NO_LABEL];
  };
  const assigneeKeys = (i: Issue) => (i.assignee_ids.length ? i.assignee_ids : [NO_ASSIGNEE]);

  const byLabel = useMemo(() => {
    const m = new Map<string, { key: string; name: string; color: string; issues: Issue[] }>();
    for (const i of issues)
      for (const k of labelKeys(i)) {
        const l = data?.labels.find((x) => x.name.toLowerCase() === k);
        const g = m.get(k) ?? { key: k, name: l?.name ?? 'No label', color: l?.color ?? '#a1a1aa', issues: [] };
        g.issues.push(i);
        m.set(k, g);
      }
    return [...m.values()].sort((a, b) => (a.key === NO_LABEL ? 1 : b.key === NO_LABEL ? -1 : pts(b.issues) - pts(a.issues) || b.issues.length - a.issues.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const byAssignee = useMemo(() => {
    const m = new Map<string, { key: string; user: User | null; issues: Issue[] }>();
    for (const i of issues)
      for (const k of assigneeKeys(i)) {
        const g = m.get(k) ?? { key: k, user: k === NO_ASSIGNEE ? null : (users.get(k) ?? null), issues: [] };
        g.issues.push(i);
        m.set(k, g);
      }
    return [...m.values()].sort((a, b) => (a.key === NO_ASSIGNEE ? 1 : b.key === NO_ASSIGNEE ? -1 : pts(b.issues) - pts(a.issues) || b.issues.length - a.issues.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, users.size]);

  const shown = issues.filter((i) => (!labelFilter || labelKeys(i).includes(labelFilter)) && (!assigneeFilter || assigneeKeys(i).includes(assigneeFilter)));
  const done = issues.filter(isDone);
  const cancelled = issues.length - done.length;
  const unestimated = done.filter((i) => i.estimate == null).length;
  const contributors = new Set(done.flatMap((i) => i.assignee_ids)).size;
  const shownCancelledPts = shown.filter((i) => !isDone(i)).reduce((a, i) => a + (i.estimate ?? 0), 0);
  const assigneeName = (k: string) => (k === NO_ASSIGNEE ? 'Unassigned' : (users.get(k)?.name ?? 'Unknown'));

  const exportCsv = () => {
    const esc = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const rows = [
      ['Key', 'Title', 'Status', 'Labels', 'Assignees', 'Story points', 'Closed at'],
      ...shown.map((i) => [
        i.key,
        i.title,
        i.state.name,
        i.label_ids.map((id) => labelById.get(id)?.name).filter(Boolean).join('; '),
        i.assignee_ids.map(assigneeName).join('; '),
        i.estimate ?? '',
        i.completed_at ?? '',
      ]),
      [],
      ['Total', `${shown.length} issues`, '', '', '', pts(shown), ''],
    ];
    const blob = new Blob([rows.map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `tasklane-report-${project || 'all'}-${period}-${ymd(from)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <ClipboardCheck className="size-4 text-zinc-500" />
        <span className="font-medium">Reports</span>
        <span className="text-sm text-zinc-500">Completed work</span>
        <div className="ml-auto flex items-center gap-2">
          <select className={ctlCls} value={project} onChange={(e) => set({ project: e.target.value, label: null, assignee: null })}>
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.key}>
                {p.name}
              </option>
            ))}
          </select>
          <button onClick={exportCsv} disabled={!shown.length} className={cx(ctlCls, 'flex items-center gap-1 hover:bg-zinc-50 disabled:opacity-50 dark:hover:bg-zinc-800')} title="Download the rows below as CSV">
            <Download className="size-3.5" /> CSV
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
        <div className="flex divide-x divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-700 dark:border-zinc-700" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p.value} className={segBtn(period === p.value)} onClick={() => set({ period: p.value, date: ymd(startOf(p.value, from)) })}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <button className={cx(ctlCls, 'px-1.5')} onClick={() => set({ date: ymd(shift(period, from, -1)) })} title={`Previous ${period}`}>
            <ChevronLeft className="size-3.5" />
          </button>
          {period === 'month' ? (
            <input type="month" className={ctlCls} value={ymd(from).slice(0, 7)} onChange={(e) => e.target.value && set({ date: `${e.target.value}-01` })} />
          ) : (
            <input type="date" className={ctlCls} value={ymd(from)} onChange={(e) => e.target.value && set({ date: e.target.value })} />
          )}
          <button className={cx(ctlCls, 'px-1.5')} onClick={() => set({ date: ymd(shift(period, from, 1)) })} title={`Next ${period}`}>
            <ChevronRight className="size-3.5" />
          </button>
          <button className={cx(ctlCls, 'hover:bg-zinc-50 dark:hover:bg-zinc-800')} onClick={() => set({ date: null })}>
            {period === 'day' ? 'Today' : `This ${period}`}
          </button>
        </div>
        <span className="text-sm font-medium">{rangeTitle(period, from, to)}</span>
        <div className="ml-auto">
          <Toggle checked={withCancelled} onChange={(v) => set({ cancelled: v ? null : 'false' })} label={<span className="text-xs">Include cancelled</span>} />
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        {isLoading || !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !issues.length ? (
          <Empty icon={<ClipboardCheck className="size-10" />} title="Nothing closed in this period">
            Pick another {period} or project.
          </Empty>
        ) : (
          <div className="w-full max-w-[1600px] space-y-6 px-6 py-6 lg:px-8">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile label="Story points achieved" value={fmtPts(pts(issues))} sub={unestimated ? `${unestimated} done without points` : 'all done issues estimated'} />
              <Tile label="Issues done" value={done.length} sub={cancelled ? `+ ${cancelled} cancelled` : undefined} />
              <Tile label="Without label" value={byLabel.find((g) => g.key === NO_LABEL)?.issues.length ?? 0} />
              <Tile label="Contributors" value={contributors} />
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Panel title="By label" subtitle="Issues with several labels count once per label · click to filter">
                <BreakdownTable
                  head="Label"
                  rows={byLabel.map((g) => ({
                    key: g.key,
                    cell: g.key === NO_LABEL ? <span className="italic text-zinc-500">No label</span> : <LabelChip label={g} />,
                    n: g.issues.length,
                    pts: pts(g.issues),
                  }))}
                  active={labelFilter}
                  onPick={(k) => set({ label: labelFilter === k ? null : k })}
                />
              </Panel>
              <Panel title="By assignee" subtitle="Shared issues credit their points to each assignee · click to filter">
                <BreakdownTable
                  head="Assignee"
                  rows={byAssignee.map((g) => ({
                    key: g.key,
                    cell: (
                      <span className="flex items-center gap-2">
                        <Avatar user={g.user} size={18} />
                        <span className={cx('truncate', !g.user && 'italic text-zinc-500')}>{assigneeName(g.key)}</span>
                      </span>
                    ),
                    n: g.issues.length,
                    pts: pts(g.issues),
                  }))}
                  active={assigneeFilter}
                  onPick={(k) => set({ assignee: assigneeFilter === k ? null : k })}
                />
              </Panel>
            </div>

            <section className="rounded-xl border border-zinc-200 dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-2 px-4 pt-4">
                <h2 className="text-sm font-medium">Closed issues</h2>
                {labelFilter && (
                  <FilterPill onClear={() => set({ label: null })}>
                    Label: {labelFilter === NO_LABEL ? 'No label' : (byLabel.find((g) => g.key === labelFilter)?.name ?? labelFilter)}
                  </FilterPill>
                )}
                {assigneeFilter && <FilterPill onClear={() => set({ assignee: null })}>Assignee: {assigneeName(assigneeFilter)}</FilterPill>}
              </div>
              <div className="overflow-x-auto">
                <table className="mt-3 w-full text-sm">
                  <thead className="text-left text-xs text-zinc-500">
                    <tr className="border-b border-zinc-100 dark:border-zinc-800">
                      <th className="px-4 pb-2 font-medium">Issue</th>
                      <th className="pb-2 font-medium">Status</th>
                      <th className="pb-2 font-medium">Labels</th>
                      <th className="pb-2 font-medium">Assignees</th>
                      <th className="pb-2 text-right font-medium">Points</th>
                      <th className="px-4 pb-2 text-right font-medium">Closed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((i) => (
                      <tr
                        key={i.id}
                        onClick={() => set({ peek: i.key })}
                        className={cx('cursor-pointer border-b border-zinc-100 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900', !isDone(i) && 'text-zinc-400')}
                      >
                        <td className="max-w-[420px] px-4 py-2">
                          <span className="flex items-center gap-2">
                            <span className="shrink-0 text-xs text-zinc-500">{i.key}</span>
                            <span className={cx('truncate', !isDone(i) && 'line-through')}>{i.title}</span>
                          </span>
                        </td>
                        <td className="py-2">
                          <span className="flex items-center gap-1.5 whitespace-nowrap">
                            <StateIcon category={i.state.category} color={i.state.color} className="size-3.5" />
                            {i.state.name}
                          </span>
                        </td>
                        <td className="py-2">
                          {i.label_ids.length ? (
                            <span className="flex flex-wrap gap-1">
                              {i.label_ids.map((id) => labelById.get(id)).filter((l): l is NonNullable<typeof l> => !!l).map((l) => <LabelChip key={l.id} label={l} />)}
                            </span>
                          ) : (
                            <span className="text-xs italic text-zinc-400">No label</span>
                          )}
                        </td>
                        <td className="py-2">
                          {i.assignee_ids.length ? (
                            <span className="flex flex-col gap-0.5">
                              {i.assignee_ids.map((id) => (
                                <span key={id} className="flex items-center gap-1.5 whitespace-nowrap">
                                  <Avatar user={users.get(id)} size={16} />
                                  {assigneeName(id)}
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="text-xs italic text-zinc-400">Unassigned</span>
                          )}
                        </td>
                        <td className="py-2 text-right tabular-nums">{i.estimate == null ? <span className="text-zinc-400">–</span> : fmtPts(i.estimate)}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-right text-xs text-zinc-500">
                          {i.completed_at && new Date(i.completed_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="font-medium">
                      <td className="px-4 py-3" colSpan={4}>
                        Total · {shown.filter(isDone).length} done{shown.length > shown.filter(isDone).length ? `, ${shown.length - shown.filter(isDone).length} cancelled` : ''}
                        {shownCancelledPts > 0 && <span className="ml-2 text-xs font-normal text-zinc-500">({fmtPts(shownCancelledPts)} cancelled pts not counted)</span>}
                      </td>
                      <td className="py-3 text-right tabular-nums">{fmtPts(pts(shown))} pts</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

function BreakdownTable({ head, rows, active, onPick }: { head: string; rows: { key: string; cell: ReactNode; n: number; pts: number }[]; active: string | null; onPick: (k: string) => void }) {
  const totalPts = rows.reduce((a, r) => Math.max(a, r.pts), 0) || 1;
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-zinc-500">
        <tr>
          <th className="pb-2 font-medium">{head}</th>
          <th className="w-1/3 pb-2 font-medium" />
          <th className="pb-2 text-right font-medium">Issues</th>
          <th className="pb-2 text-right font-medium">Points</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr
            key={r.key}
            onClick={() => onPick(r.key)}
            className={cx('cursor-pointer border-t border-zinc-100 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900', active === r.key && 'bg-brand-50 dark:bg-zinc-800')}
          >
            <td className="max-w-[220px] py-1.5 pr-2">{r.cell}</td>
            <td className="py-1.5 pr-3">
              <div className="h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800">
                <div className="h-1.5 rounded-full bg-brand-500" style={{ width: `${(r.pts / totalPts) * 100}%` }} />
              </div>
            </td>
            <td className="py-1.5 text-right tabular-nums">{r.n}</td>
            <td className="py-1.5 text-right tabular-nums">{fmtPts(r.pts)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Tile({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 px-4 py-3 dark:border-zinc-800">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-zinc-500">{sub}</div>}
    </div>
  );
}

function Panel({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-sm font-medium">{title}</h2>
      {subtitle && <p className="text-xs text-zinc-500">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function FilterPill({ children, onClear }: { children: ReactNode; onClear: () => void }) {
  return (
    <button onClick={onClear} className="rounded-full border border-zinc-200 px-2 py-0.5 text-xs text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800" title="Clear filter">
      {children} ×
    </button>
  );
}
