import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Clock, Plus, RefreshCcw, Sparkles } from '../icons';
import { api, useMe, useProjects, type Cycle, type Issue } from '../api';
import { Avatar, Empty, PriorityIcon, ProgressBar, Spinner, StateIcon, TypeIcon, cx, fmtDate, timeAgo } from '../ui';
import { openCreateIssue } from '../components/CreateIssueModal';

interface HomeData {
  assigned: Issue[];
  overdue: Issue[];
  created: Issue[];
  recent: { id: string; field: string; old_value: string | null; new_value: string | null; created_at: string; issue_key: string; issue_title: string; actor_name: string | null; actor_color: string | null; actor_avatar?: string | null }[];
  activeCycles: (Cycle & { project_key: string; total: number; done: number })[];
  workspaceName: string;
}

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

const FIELD_TEXT: Record<string, string> = {
  created: 'created',
  state_id: 'changed the state of',
  priority: 'changed the priority of',
  assignees: 'changed assignees on',
  labels: 'updated labels on',
  title: 'renamed',
  description: 'edited the description of',
  estimate: 'estimated',
  cycle_id: 'moved to a sprint',
  parent_id: 'changed the parent of',
  due_date: 'set the due date of',
  start_date: 'set the start date of',
  type_id: 'changed the type of',
  modules: 'changed epics of',
  intake_status: 'triaged',
};

export function IssueLine({ issue, color }: { issue: Issue; color?: string }) {
  const [params, setParams] = useSearchParams();
  const overdue = issue.due_date && issue.due_date < new Date().toISOString().slice(0, 10) && !['completed', 'cancelled'].includes(issue.state.category);
  return (
    <button
      onClick={() => {
        params.set('peek', issue.key);
        setParams(params);
      }}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
    >
      <PriorityIcon priority={issue.priority} className="size-3.5 shrink-0" />
      <StateIcon category={issue.state.category} color={issue.state.color} className="size-3.5 shrink-0" />
      <span className="w-20 shrink-0 truncate text-xs text-zinc-500">
        {color && <span className="mr-1 inline-block size-2 rounded-full align-middle" style={{ background: color }} />}
        {issue.key}
      </span>
      <TypeIcon type={issue.type} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{issue.title}</span>
      {issue.due_date && <span className={cx('shrink-0 text-xs', overdue ? 'font-medium text-red-600' : 'text-zinc-500')}>{fmtDate(issue.due_date)}</span>}
    </button>
  );
}

function Card({ title, icon, children, action }: { title: string; icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/40">
      <header className="flex items-center gap-2 border-b border-zinc-100 px-4 py-2.5 text-sm font-medium dark:border-zinc-800">
        {icon}
        <span className="flex-1">{title}</span>
        {action}
      </header>
      <div className="p-2">{children}</div>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'red' | 'green' }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/40">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className={cx('mt-1 text-2xl font-semibold tabular-nums', tone === 'red' && 'text-red-600', tone === 'green' && 'text-green-600')}>{value}</div>
    </div>
  );
}

export function HomePage() {
  const { data: me } = useMe();
  const { data: projects = [] } = useProjects();
  const { data, isLoading } = useQuery({ queryKey: ['home'], queryFn: () => api<HomeData>('/api/home') });
  const colors = new Map(projects.map((p) => [p.id, p.color]));
  const firstName = me?.user?.name.split(' ')[0] ?? '';

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center border-b border-zinc-200 px-4 dark:border-zinc-800">
        <span className="font-medium">Home</span>
        <span className="ml-2 text-sm text-zinc-500">{data?.workspaceName}</span>
      </div>
      <div className="flex-1 overflow-auto">
        <div className="w-full max-w-[1600px] space-y-6 px-6 py-6 lg:px-8">
          <div>
            <h1 className="text-2xl font-semibold">
              {greeting()}, {firstName}
            </h1>
            <p className="mt-1 text-sm text-zinc-500">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
          </div>

          <button
            onClick={() => openCreateIssue({})}
            className="flex w-full items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-left text-sm text-zinc-400 shadow-sm hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <Plus className="size-4" />
            <span className="flex-1">Capture an issue… (press C anywhere)</span>
            <span className="flex items-center gap-1 text-xs">
              <Sparkles className="size-3.5 text-[#d97757]" /> Draft with Claude in the editor
            </span>
          </button>

          {isLoading || !data ? (
            <div className="flex justify-center py-12">
              <Spinner />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Assigned to me" value={data.assigned.length} />
                <Stat label="In progress" value={data.assigned.filter((i) => i.state.category === 'started').length} />
                <Stat label="Overdue" value={data.overdue.length} tone={data.overdue.length ? 'red' : undefined} />
                <Stat label="Active sprints" value={data.activeCycles.length} />
              </div>

              <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
                <div className="space-y-6">
                  <Card title="Assigned to me" icon={<CheckCircle2 className="size-4 text-zinc-400" />} action={<Link to="/my-issues" className="text-xs text-brand-600">View all</Link>}>
                    {data.assigned.length ? (
                      data.assigned.slice(0, 15).map((i) => <IssueLine key={i.id} issue={i} color={colors.get(i.project_id)} />)
                    ) : (
                      <Empty title="You're all clear">Nothing open is assigned to you.</Empty>
                    )}
                  </Card>
                  {!!data.overdue.length && (
                    <Card title="Overdue" icon={<AlertCircle className="size-4 text-red-500" />}>
                      {data.overdue.map((i) => (
                        <IssueLine key={i.id} issue={i} color={colors.get(i.project_id)} />
                      ))}
                    </Card>
                  )}
                  <Card title="Created by me" icon={<Plus className="size-4 text-zinc-400" />}>
                    {data.created.length ? data.created.map((i) => <IssueLine key={i.id} issue={i} color={colors.get(i.project_id)} />) : <div className="px-2 py-3 text-sm text-zinc-500">No issues yet.</div>}
                  </Card>
                </div>
                <div className="space-y-6">
                  <Card title="Active sprints" icon={<RefreshCcw className="size-4 text-zinc-400" />}>
                    {data.activeCycles.length ? (
                      data.activeCycles.map((c) => {
                        const daysLeft = c.end_date ? Math.ceil((new Date(c.end_date + 'T23:59:59').getTime() - Date.now()) / 86400_000) : null;
                        return (
                          <Link key={c.id} to={`/p/${c.project_key}/cycles/${c.id}`} className="block rounded-md px-2 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-800/70">
                            <div className="flex items-center gap-2 text-sm">
                              <span className="font-medium">{c.name}</span>
                              <span className="text-xs text-zinc-500">{c.project_key}</span>
                              <span className="ml-auto text-xs tabular-nums text-zinc-500">
                                {c.done}/{c.total}
                                {daysLeft != null && ` · ${daysLeft >= 0 ? `${daysLeft}d left` : `${-daysLeft}d over`}`}
                              </span>
                            </div>
                            <ProgressBar value={c.done} total={c.total} className="mt-1.5" />
                          </Link>
                        );
                      })
                    ) : (
                      <div className="px-2 py-3 text-sm text-zinc-500">No sprint is running.</div>
                    )}
                  </Card>
                  <Card title="Recent activity" icon={<Clock className="size-4 text-zinc-400" />}>
                    <div className="max-h-[520px] overflow-y-auto scrollbar-thin">
                      {data.recent.map((a) => (
                        <ActivityRow key={a.id} a={a} />
                      ))}
                      {!data.recent.length && <div className="px-2 py-3 text-sm text-zinc-500">No activity yet.</div>}
                    </div>
                  </Card>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ActivityRow({ a }: { a: HomeData['recent'][number] }) {
  const [params, setParams] = useSearchParams();
  return (
    <button
      onClick={() => {
        params.set('peek', a.issue_key);
        setParams(params);
      }}
      className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
    >
      <span className="mt-0.5">
        <Avatar user={a.actor_name ? { name: a.actor_name, color: a.actor_color ?? '#64748b', avatar_url: a.actor_avatar, is_bot: 0 } : null} size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="font-medium">{a.actor_name ?? 'System'}</span> <span className="text-zinc-500">{FIELD_TEXT[a.field] ?? `updated ${a.field} on`}</span>{' '}
        <span className="text-zinc-500">{a.issue_key}</span> <span className="truncate">{a.issue_title}</span>
        <span className="block text-xs text-zinc-400">{timeAgo(a.created_at)}</span>
      </span>
    </button>
  );
}
