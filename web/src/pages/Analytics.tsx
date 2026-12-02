import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BarChart3 } from '../icons';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { api, useModules, useProject, useProjects, type Priority } from '../api';
import { Avatar, Empty, PRIORITIES, PRIORITY_LABEL, Popover, PriorityIcon, Spinner, cx, fmtDate } from '../ui';

interface AnalyticsData {
  byState: { category: string; name: string; color: string; n: number; pts: number }[];
  byAssignee: { id: string; name: string; color: string | null; avatar_url?: string | null; n: number; done: number; pts: number }[];
  byPriority: { priority: Priority; n: number }[];
  byLabel: { name: string; color: string; n: number }[];
  byType: { name: string; color: string; n: number }[];
  trend: { week: string; created: number; closed: number }[];
  bucket?: 'week' | 'month';
  totals: { total?: number; open?: number; overdue?: number; done_pts?: number; pts?: number; logged_minutes?: number };
}

const PRIORITY_COLOR: Record<Priority, string> = { urgent: '#dc2626', high: '#f97316', medium: '#f59e0b', low: '#0ea5e9', none: '#a1a1aa' };
const CREATED = '#6366f1';
const CLOSED = '#22c55e';

const selectCls = 'h-7 rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900';

export function AnalyticsPage() {
  const { key: routeKey } = useParams();
  const { data: projects = [] } = useProjects();
  const [picked, setPicked] = useState('');
  const projectKey = routeKey ?? (picked || undefined);
  const { data: project } = useProject(projectKey);
  const { data: modules = [] } = useModules(projectKey);
  const [cycle, setCycle] = useState('');
  const [mod, setMod] = useState('');
  const [range, setRange] = useState<DateRange>({ preset: 'all' });
  const { from, to } = resolveRange(range);
  const qs = new URLSearchParams();
  if (projectKey) qs.set('project', projectKey);
  if (projectKey && cycle) qs.set('cycle', cycle);
  if (projectKey && mod) qs.set('module', mod);
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const { data, isLoading } = useQuery({ queryKey: ['analytics', qs.toString()], queryFn: () => api<AnalyticsData>(`/api/analytics?${qs}`) });

  const t = data?.totals ?? {};
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <BarChart3 className="size-4 text-zinc-500" />
        <span className="font-medium">Analytics</span>
        {routeKey && <span className="text-sm text-zinc-500">{project?.name}</span>}
        <div className="ml-auto flex items-center gap-2">
          <DateRangePicker value={range} onChange={setRange} />
          {!routeKey && (
            <select
              className={selectCls}
              value={picked}
              onChange={(e) => {
                setPicked(e.target.value);
                setCycle('');
                setMod('');
              }}
            >
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.key}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          {project && (
            <>
              <select className={selectCls} value={cycle} onChange={(e) => setCycle(e.target.value)}>
                <option value="">All sprints</option>
                {project.cycles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.status === 'active' ? ' (active)' : ''}
                  </option>
                ))}
              </select>
              <select className={selectCls} value={mod} onChange={(e) => setMod(e.target.value)}>
                <option value="">All epics</option>
                {modules.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>
      <div className="flex-1 overflow-auto">
        {isLoading || !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !t.total && !data.trend.some((d) => d.created || d.closed) ? (
          <Empty icon={<BarChart3 className="size-10" />} title={range.preset === 'all' ? 'No data yet' : 'No issues in this date range'}>
            {range.preset === 'all' ? 'Analytics appear once issues exist in the selected scope.' : 'Try a wider date range.'}
          </Empty>
        ) : (
          <div className="w-full max-w-[1600px] space-y-6 px-6 py-6 lg:px-8">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Tile label="Open issues" value={t.open ?? 0} sub={`of ${t.total} ${range.preset === 'all' ? 'total' : 'created in range'}`} />
              <Tile label="Overdue" value={t.overdue ?? 0} tone={t.overdue ? 'red' : undefined} />
              <Tile label="Total points" value={fmtNum(t.pts ?? 0)} />
              <Tile label="Points done" value={fmtNum(t.done_pts ?? 0)} sub={t.pts ? `${Math.round(((t.done_pts ?? 0) / t.pts) * 100)}%` : undefined} />
              <Tile label="Hours logged" value={fmtNum((t.logged_minutes ?? 0) / 60)} />
            </div>

            <Panel title="Work by state" subtitle="Issue count per workflow state">
              <StackedBar segments={data.byState.map((s) => ({ label: s.name, value: s.n, color: s.color, extra: `${fmtNum(s.pts)} pts` }))} />
            </Panel>

            <Panel title="Created vs closed" subtitle={`Issues per ${data.bucket ?? 'week'}, ${range.preset === 'all' ? 'last 12 weeks' : rangeLabel(range).toLowerCase()}`}>
              <TrendChart data={data.trend} bucket={data.bucket ?? 'week'} />
            </Panel>

            <div className="grid gap-6 lg:grid-cols-2">
              <Panel title="Workload by assignee" subtitle="Completed / assigned issues and estimate points">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-zinc-500">
                    <tr>
                      <th className="pb-2 font-medium">Assignee</th>
                      <th className="pb-2 font-medium">Progress</th>
                      <th className="pb-2 text-right font-medium">Done / total</th>
                      <th className="pb-2 text-right font-medium">Points</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byAssignee.map((a) => (
                      <tr key={a.id} className="border-t border-zinc-100 dark:border-zinc-800">
                        <td className="py-1.5">
                          <span className="flex items-center gap-2">
                            <Avatar user={a.id === 'none' ? null : { name: a.name, color: a.color ?? '#64748b', avatar_url: a.avatar_url, is_bot: 0 }} size={18} />
                            <span className="truncate">{a.name}</span>
                          </span>
                        </td>
                        <td className="w-1/3 py-1.5">
                          <div className="h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800" title={`${a.done} of ${a.n} done`}>
                            <div className="h-full rounded-full" style={{ width: `${a.n ? (a.done / a.n) * 100 : 0}%`, background: CLOSED }} />
                          </div>
                        </td>
                        <td className="py-1.5 text-right tabular-nums">
                          {a.done} / {a.n}
                        </td>
                        <td className="py-1.5 text-right tabular-nums">{fmtNum(a.pts)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>
              <Panel title="Open issues by priority">
                <BarList
                  items={PRIORITIES.map((p) => ({ label: PRIORITY_LABEL[p], value: data.byPriority.find((x) => x.priority === p)?.n ?? 0, color: PRIORITY_COLOR[p], icon: <PriorityIcon priority={p} className="size-3.5" /> }))}
                />
              </Panel>
              <Panel title="Top labels">
                {data.byLabel.length ? <BarList items={data.byLabel.map((l) => ({ label: l.name, value: l.n, color: l.color }))} /> : <p className="text-sm text-zinc-500">No labeled issues.</p>}
              </Panel>
              <Panel title="By issue type">
                {data.byType.length ? <BarList items={data.byType.map((l) => ({ label: l.name, value: l.n, color: l.color }))} /> : <p className="text-sm text-zinc-500">No typed issues.</p>}
              </Panel>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const fmtNum = (n: number) => (Math.round(n * 10) / 10).toLocaleString();

function Tile({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: string; tone?: 'red' }) {
  return (
    <div className="rounded-xl border border-zinc-200 px-4 py-3 dark:border-zinc-800">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className={cx('mt-1 text-2xl font-semibold tabular-nums', tone === 'red' && 'text-red-600')}>{value}</div>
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

function StackedBar({ segments }: { segments: { label: string; value: number; color: string; extra?: string }[] }) {
  const total = segments.reduce((a, s) => a + s.value, 0) || 1;
  return (
    <div>
      <div className="flex h-6 w-full overflow-hidden rounded-md bg-zinc-100 dark:bg-zinc-800" role="img" aria-label="Issues by state">
        {segments
          .filter((s) => s.value > 0)
          .map((s) => (
            <div key={s.label} className="h-full border-r border-white/70 last:border-r-0 dark:border-zinc-950/70" style={{ width: `${(s.value / total) * 100}%`, background: s.color }} title={`${s.label}: ${s.value} (${Math.round((s.value / total) * 100)}%)`} />
          ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
        {segments.map((s) => (
          <span key={s.label} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
            <span>{s.label}</span>
            <span className="tabular-nums text-zinc-500">
              {s.value}
              {s.extra ? ` · ${s.extra}` : ''}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

function BarList({ items }: { items: { label: string; value: number; color: string; icon?: ReactNode }[] }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="space-y-2">
      {items.map((i) => (
        <div key={i.label} className="grid grid-cols-[120px_1fr_40px] items-center gap-3 text-sm" title={`${i.label}: ${i.value}`}>
          <span className="flex items-center gap-1.5 truncate">
            {i.icon ?? <span className="size-2.5 shrink-0 rounded-full" style={{ background: i.color }} />}
            <span className="truncate">{i.label}</span>
          </span>
          <div className="h-2.5 rounded-full bg-zinc-100 dark:bg-zinc-800">
            <div className="h-full rounded-full" style={{ width: `${(i.value / max) * 100}%`, background: i.color }} />
          </div>
          <span className="text-right tabular-nums text-zinc-600 dark:text-zinc-400">{i.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Grouped bars with a y-axis; buckets are keyed by their Monday (YYYY-MM-DD) or month (YYYY-MM). */
function TrendChart({ data, bucket }: { data: AnalyticsData['trend']; bucket: 'week' | 'month' }) {
  const label = (k: string) => (bucket === 'month' ? new Date(k + '-01T00:00:00').toLocaleDateString(undefined, { month: 'short', year: data.length > 12 ? '2-digit' : undefined }) : fmtDate(k));
  const every = Math.max(1, Math.ceil(data.length / 14)); // thin out axis labels on long ranges
  const W = 720;
  const H = 220;
  const pad = { l: 32, r: 8, t: 10, b: 28 };
  const max = Math.max(1, ...data.flatMap((d) => [d.created, d.closed]));
  const step = Math.max(1, Math.ceil(max / 4));
  const ticks = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step);
  const top = ticks[ticks.length - 1] || 1;
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const slot = innerW / data.length;
  const bw = Math.min(14, slot / 3);
  const y = (v: number) => pad.t + innerH - (v / top) * innerH;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Issues created and closed per ${bucket}`}>
        {ticks.map((tk) => (
          <g key={tk}>
            <line x1={pad.l} x2={W - pad.r} y1={y(tk)} y2={y(tk)} className="stroke-zinc-200 dark:stroke-zinc-800" />
            <text x={pad.l - 6} y={y(tk) + 4} textAnchor="end" className="fill-zinc-500 text-[10px]">
              {tk}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const cx0 = pad.l + slot * i + slot / 2;
          return (
            <g key={d.week}>
              <rect x={cx0 - bw - 1} y={y(d.created)} width={bw} height={innerH + pad.t - y(d.created)} rx={2} fill={CREATED}>
                <title>{`${bucket === 'week' ? 'Week of ' : ''}${label(d.week)}: ${d.created} created`}</title>
              </rect>
              <rect x={cx0 + 1} y={y(d.closed)} width={bw} height={innerH + pad.t - y(d.closed)} rx={2} fill={CLOSED}>
                <title>{`${bucket === 'week' ? 'Week of ' : ''}${label(d.week)}: ${d.closed} closed`}</title>
              </rect>
              {i % every === 0 && (
                <text x={cx0} y={H - 10} textAnchor="middle" className="fill-zinc-500 text-[10px]">
                  {label(d.week)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex gap-4 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: CREATED }} /> Created
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: CLOSED }} /> Closed
        </span>
      </div>
    </div>
  );
}

// ---------- Date range ----------
type Preset = 'all' | '7d' | '30d' | '90d' | '6m' | '12m' | 'ytd' | 'custom';
interface DateRange {
  preset: Preset;
  from?: string;
  to?: string;
}
const PRESETS: { id: Exclude<Preset, 'custom'>; label: string }[] = [
  { id: 'all', label: 'All time' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: '6m', label: 'Last 6 months' },
  { id: '12m', label: 'Last 12 months' },
  { id: 'ytd', label: 'Year to date' },
];
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function resolveRange(r: DateRange): { from?: string; to?: string } {
  if (r.preset === 'custom') return { from: r.from, to: r.to };
  if (r.preset === 'all') return {};
  const now = new Date();
  const start = new Date(now);
  if (r.preset === '7d') start.setDate(now.getDate() - 6);
  if (r.preset === '30d') start.setDate(now.getDate() - 29);
  if (r.preset === '90d') start.setDate(now.getDate() - 89);
  if (r.preset === '6m') start.setMonth(now.getMonth() - 6);
  if (r.preset === '12m') start.setFullYear(now.getFullYear() - 1);
  if (r.preset === 'ytd') start.setMonth(0, 1);
  return { from: isoDay(start), to: isoDay(now) };
}

function rangeLabel(r: DateRange) {
  if (r.preset !== 'custom') return PRESETS.find((p) => p.id === r.preset)!.label;
  if (r.from && r.to) return `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
  if (r.from) return `Since ${fmtDate(r.from)}`;
  if (r.to) return `Until ${fmtDate(r.to)}`;
  return 'Custom range';
}

function DateRangePicker({ value, onChange }: { value: DateRange; onChange: (r: DateRange) => void }) {
  const resolved = resolveRange(value);
  const [from, setFrom] = useState(resolved.from ?? '');
  const [to, setTo] = useState(resolved.to ?? '');
  const invalid = !!from && !!to && from > to;
  return (
    <Popover
      align="end"
      width={300}
      trigger={({ toggle, open }) => (
        <button
          onClick={() => {
            if (!open) {
              const r = resolveRange(value);
              setFrom(r.from ?? '');
              setTo(r.to ?? '');
            }
            toggle();
          }}
          className={cx(selectCls, 'inline-flex items-center gap-1.5 hover:bg-zinc-50 dark:hover:bg-zinc-800', value.preset !== 'all' && 'border-brand-500 text-brand-700 dark:text-brand-500')}
        >
          <CalendarDays className="size-3.5" />
          {rangeLabel(value)}
          <ChevronDown className="size-3 text-zinc-400" />
        </button>
      )}
    >
      {(close) => (
        <div className="flex">
          <div className="w-32 shrink-0 border-r border-zinc-200 p-1 dark:border-zinc-800">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  onChange({ preset: p.id });
                  close();
                }}
                className={cx('block w-full rounded px-2 py-1.5 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800', value.preset === p.id && 'bg-zinc-100 font-medium dark:bg-zinc-800')}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="flex-1 space-y-2 p-3">
            <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">Custom range</div>
            <label className="block text-[11px] text-zinc-500">
              From
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="mt-0.5 w-full rounded border border-zinc-200 px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900" />
            </label>
            <label className="block text-[11px] text-zinc-500">
              To
              <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="mt-0.5 w-full rounded border border-zinc-200 px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900" />
            </label>
            {invalid && <p className="text-[11px] text-red-600">Start date must be before end date.</p>}
            <button
              disabled={invalid || (!from && !to)}
              onClick={() => {
                onChange({ preset: 'custom', from: from || undefined, to: to || undefined });
                close();
              }}
              className="w-full rounded-md bg-brand-600 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
