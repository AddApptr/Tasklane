import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import {
  AlertTriangle,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Kanban,
  Layers3,
  List,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCcw,
  Trash2,
  CheckCircle2,
} from 'lucide-react';
import { api, useIssues, useModules, useProject, useProjectDetails, useProjects, useUpdateIssue, useUserMap, useUsers, type Cycle, type Issue, type Module, type Project, type ProjectDetail } from '../api';
import {
  Avatar,
  Button,
  Empty,
  Field,
  Input,
  MenuItem,
  Modal,
  Popover,
  PriorityIcon,
  ProgressBar,
  SelectMenu,
  Spinner,
  StateIcon,
  Textarea,
  TypeIcon,
  cx,
  estimateLabel,
  fmtDate,
  timeAgo,
  toast,
  toastError,
} from '../ui';
import { IssuesExplorer } from './IssuesExplorer';
import { ProjectIcon } from '../components/appearance';
import { addDays, canEditProject, diffDays, todayStr, usePeek } from '../components/layouts/shared';
import { openCreateIssue } from '../components/CreateIssueModal';

// ---------- Shared chrome ----------
function Crumbs({ project, children }: { project?: ProjectDetail; children?: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {project && (
        <>
          <ProjectIcon project={project} size={20} />
          <span className="truncate text-zinc-500">{project.name}</span>
          <span className="text-zinc-300 dark:text-zinc-600">/</span>
        </>
      )}
      <span className="truncate">{children}</span>
    </span>
  );
}

function PageHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 text-[14px] font-medium dark:border-zinc-800">
      {children}
      <div className="ml-auto flex items-center gap-1.5">{actions}</div>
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
export function ProjectIssuesPage() {
  const { key } = useParams();
  const { data: project, isLoading } = useProject(key);
  const sources = useSourceProjects(project);
  if (isLoading) return <div className="flex justify-center py-16"><Spinner className="size-5" /></div>;
  if (sources) return <IssuesExplorer key={key} storageKey={`board-issues:${key}`} sources={sources} background={project?.background} title={<Crumbs project={project}>Issues</Crumbs>} />;
  return <IssuesExplorer key={key} projectKey={key} storageKey={`project:${key}`} title={<Crumbs project={project}>Issues</Crumbs>} />;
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

function daysLeftLabel(cycle: Cycle) {
  if (!cycle.end_date) return null;
  const d = diffDays(todayStr(), cycle.end_date);
  return d >= 0 ? `${d} day${d === 1 ? '' : 's'} left` : `${-d} day${d === -1 ? '' : 's'} over`;
}

/** Aggregated board: the active sprints of every source project on one board. */
function AggregateSprintBoard({ project, sources }: { project: ProjectDetail; sources: Project[] }) {
  const details = useProjectDetails(sources.map((p) => p.key));
  const loaded = sources.every((p) => details.has(p.key));
  const activeOf = (p: Project) => details.get(p.key)?.cycles.find((c) => c.status === 'active');
  const running = sources.filter((p) => activeOf(p));
  const idle = sources.filter((p) => !activeOf(p));
  return (
    <IssuesExplorer
      key={project.key}
      storageKey={`board:${project.key}`}
      sources={sources}
      baseFilters={{ cycle: 'active' }}
      defaultLayout="board"
      background={project.background}
      title={<Crumbs project={project}>Sprint board</Crumbs>}
      banner={loaded && idle.length > 0 ? <SprintCoverageAlert running={running} idle={idle} activeOf={activeOf} /> : undefined}
      headerExtra={
        <div className="hidden items-center gap-2 text-xs font-normal text-zinc-500 lg:flex">
          {sources.map((p) => {
            const active = activeOf(p);
            return (
              <Link key={p.id} to={`/p/${p.key}/cycles`} className="flex items-center gap-1 rounded px-1 hover:bg-zinc-100 dark:hover:bg-zinc-800" title={`Plan ${p.name}`}>
                <RefreshCcw className="size-3" style={{ color: p.color }} />
                {active ? (
                  <>
                    <span className="text-zinc-700 dark:text-zinc-300">{active.name}</span>
                    {daysLeftLabel(active) && <span>· {daysLeftLabel(active)}</span>}
                  </>
                ) : (
                  <span className="italic">{p.key}: no active sprint</span>
                )}
              </Link>
            );
          })}
        </div>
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

// ---------- Sprints (cycles + backlog) ----------
export function CyclesPage() {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const sources = useSourceProjects(project);
  if (!project) return <div className="p-8"><Spinner /></div>;
  if (sources) return <AggregateSprintBoard project={project} sources={sources} />;
  return <SprintsPage key={key} />;
}

function SprintsPage() {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const [mode, setModeState] = useState<SprintMode>(() => {
    try {
      return (localStorage.getItem(`tl-sprints-mode:${key}`) as SprintMode) || 'board';
    } catch {
      return 'board';
    }
  });
  const setMode = (m: SprintMode) => {
    setModeState(m);
    try {
      localStorage.setItem(`tl-sprints-mode:${key}`, m);
    } catch {}
  };
  const { data: issues = [], isLoading } = useIssues(key, {}, { limit: '5000' });
  const update = useUpdateIssue();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const [editing, setEditing] = useState<Cycle | 'new' | null>(null);
  const [starting, setStarting] = useState<Cycle | null>(null);
  const [completing, setCompleting] = useState<Cycle | null>(null);
  const [showDone, setShowDone] = useState(false);

  const byCycle = useMemo(() => {
    const m = new Map<string, Issue[]>();
    for (const i of issues) {
      const k = i.cycle_id ?? 'none';
      m.set(k, [...(m.get(k) ?? []), i]);
    }
    for (const list of m.values()) list.sort((a, b) => a.position - b.position || b.number - a.number);
    return m;
  }, [issues]);

  if (!project) return <div className="p-8"><Spinner /></div>;
  const edit = canEditProject(project);
  const active = project.cycles.find((c) => c.status === 'active');
  const planned = project.cycles.filter((c) => c.status === 'planned');
  const completed = project.cycles.filter((c) => c.status === 'completed');
  const backlog = (byCycle.get('none') ?? []).filter((i) => !isClosed(i));

  const onEnd = (e: DragEndEvent) => {
    const issue = issues.find((i) => i.id === e.active.id);
    const target = e.over?.id ? String(e.over.id).replace(/^cycle:/, '') : null;
    if (!issue || !target) return;
    const cycleId = target === 'none' ? null : target;
    if (issue.cycle_id !== cycleId) update.mutate({ key: issue.key, patch: { cycle_id: cycleId } }, { onError: toastError });
  };

  const modals = (
    <>
      {editing && <CycleModal project={project} cycle={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {starting && <StartSprintModal project={project} cycle={starting} onClose={() => setStarting(null)} />}
      {completing && <CompleteSprintModal project={project} cycle={completing} unfinished={(byCycle.get(completing.id) ?? []).filter((i) => !isClosed(i)).length} onClose={() => setCompleting(null)} />}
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
      <PageHeader actions={edit && <Button size="sm" variant="primary" onClick={() => setEditing('new')}><Plus className="size-3.5" /> Create sprint</Button>}>
        <Crumbs project={project}>Sprints & backlog</Crumbs>
        <SprintModeTabs mode="plan" onChange={setMode} boardDisabled={!active} />
      </PageHeader>
      <div className="flex-1 overflow-auto scrollbar-thin">
        {isLoading ? (
          <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        ) : (
          <DndContext sensors={sensors} onDragEnd={onEnd}>
            <div className="w-full max-w-[1600px] space-y-4 px-6 py-4 lg:px-8">
              {active ? (
                <SprintSection project={project} cycle={active} issues={byCycle.get(active.id) ?? []} edit={edit} onEdit={() => setEditing(active)} actions={edit && <Button size="sm" onClick={() => setCompleting(active)}><CheckCircle2 className="size-3.5" /> Complete sprint</Button>} />
              ) : (
                <div className="rounded-lg border border-dashed border-zinc-300 p-4 text-center text-sm text-zinc-500 dark:border-zinc-700">No active sprint. Plan one below and start it when the team is ready.</div>
              )}
              {planned.map((c) => (
                <SprintSection key={c.id} project={project} cycle={c} issues={byCycle.get(c.id) ?? []} edit={edit} onEdit={() => setEditing(c)} actions={edit && !active && <Button size="sm" variant="primary" onClick={() => setStarting(c)}><Play className="size-3.5" /> Start sprint</Button>} />
              ))}
              <SprintSection project={project} cycle={null} issues={backlog} edit={edit} />
              {completed.length > 0 && (
                <div>
                  <button onClick={() => setShowDone(!showDone)} className="flex items-center gap-1 text-sm text-zinc-500">
                    {showDone ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />} Completed sprints ({completed.length})
                  </button>
                  {showDone && (
                    <div className="mt-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                      {completed.map((c) => {
                        const list = byCycle.get(c.id) ?? [];
                        const done = list.filter((i) => i.state.category === 'completed');
                        return (
                          <Link key={c.id} to={`/p/${project.key}/cycles/${c.id}`} className="flex items-center gap-3 px-3 py-2 text-[13px] hover:bg-zinc-50 dark:hover:bg-zinc-900">
                            <RefreshCcw className="size-4 text-zinc-400" />
                            <span className="font-medium">{c.name}</span>
                            <span className="text-xs text-zinc-500">{fmtDate(c.start_date)} – {fmtDate(c.end_date)}</span>
                            <span className="ml-auto text-xs text-zinc-500">{done.length} issues · {pts(done)} pts completed</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </DndContext>
        )}
      </div>
      {modals}
    </div>
  );
}

function SprintSection({ project, cycle, issues, edit, onEdit, actions }: { project: ProjectDetail; cycle: Cycle | null; issues: Issue[]; edit: boolean; onEdit?: () => void; actions?: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `cycle:${cycle?.id ?? 'none'}`, disabled: !edit });
  const [open, setOpen] = useState(true);
  const qc = useQueryClient();
  const done = issues.filter(isClosed);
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
    <section ref={setNodeRef} className={cx('rounded-lg border border-zinc-200 dark:border-zinc-800', isOver && 'border-brand-500 bg-brand-50/40 dark:bg-brand-600/5', cycle?.status === 'active' && 'border-brand-200 dark:border-brand-700/40')}>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <button onClick={() => setOpen(!open)} className="text-zinc-400">
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        {cycle ? (
          <Link to={`/p/${project.key}/cycles/${cycle.id}`} className="font-medium hover:underline">{cycle.name}</Link>
        ) : (
          <span className="font-medium">Backlog</span>
        )}
        {cycle?.status === 'active' && <span className="rounded bg-green-100 px-1.5 text-[11px] font-medium text-green-700 dark:bg-green-500/15 dark:text-green-400">Active</span>}
        {cycle && (cycle.start_date || cycle.end_date) && <span className="text-xs text-zinc-500">{fmtDate(cycle.start_date)} – {fmtDate(cycle.end_date)}</span>}
        <span className="text-xs text-zinc-400">{issues.length} issues · {pts(issues)} pts</span>
        <div className="ml-auto flex items-center gap-1.5">
          {cycle && issues.length > 0 && (
            <span className="hidden w-32 items-center gap-2 text-xs text-zinc-500 sm:flex">
              <ProgressBar value={done.length} total={issues.length} /> {Math.round((done.length / issues.length) * 100)}%
            </span>
          )}
          {actions}
          {edit && (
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
      {cycle?.goal && open && <div className="px-9 pb-2 text-xs text-zinc-500">Goal: {cycle.goal}</div>}
      {open && (
        <div className="border-t border-zinc-100 dark:border-zinc-800">
          {issues.map((i) => (
            <DraggableIssueRow key={i.id} issue={i} project={project} disabled={!edit} />
          ))}
          {!issues.length && <div className="px-4 py-4 text-center text-xs text-zinc-400">{cycle ? 'Drag issues here from the backlog' : 'Backlog is empty'}</div>}
        </div>
      )}
    </section>
  );
}

function DraggableIssueRow({ issue, project, disabled }: { issue: Issue; project: ProjectDetail; disabled: boolean }) {
  const { setNodeRef, attributes, listeners, isDragging, transform } = useDraggable({ id: issue.id, disabled });
  const peek = usePeek();
  const users = useUserMap();
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={() => peek(issue.key)}
      style={transform ? { transform: `translate(${transform.x}px, ${transform.y}px)` } : undefined}
      className={cx('flex h-9 cursor-pointer items-center gap-2 border-b border-zinc-100 bg-white px-4 text-[13px] last:border-b-0 hover:bg-zinc-50 dark:border-zinc-800/70 dark:bg-zinc-950 dark:hover:bg-zinc-900', isDragging && 'relative z-30 shadow-lg')}
    >
      <PriorityIcon priority={issue.priority} className="size-3.5 shrink-0" />
      <span className="w-20 shrink-0 text-xs text-zinc-500">{issue.key}</span>
      <TypeIcon type={issue.type} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{issue.title}</span>
      {issue.estimate != null && <span className="rounded border border-zinc-200 px-1.5 text-xs dark:border-zinc-700">{estimateLabel(project.estimate_scale, issue.estimate)}</span>}
      {issue.assignee_ids.slice(0, 1).map((id) => <Avatar key={id} user={users.get(id)} size={18} />)}
      <span className="flex w-28 items-center gap-1 truncate text-xs text-zinc-500">
        <StateIcon category={issue.state.category} color={issue.state.color} className="size-3.5" /> {issue.state.name}
      </span>
    </div>
  );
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
        <div className="col-span-2 flex gap-1">
          {[7, 14, 21].map((d) => (
            <button key={d} onClick={() => setEnd(addDays(start, d))} className="rounded bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">{d / 7} week{d > 7 ? 's' : ''}</button>
          ))}
        </div>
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

// ---------- Epics (stored as modules) ----------
const MODULE_STATUS: Record<Module['status'], { label: string; cls: string }> = {
  backlog: { label: 'Backlog', cls: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' },
  planned: { label: 'Planned', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300' },
  in_progress: { label: 'In progress', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
  paused: { label: 'Paused', cls: 'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300' },
  completed: { label: 'Completed', cls: 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300' },
  cancelled: { label: 'Cancelled', cls: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300' },
};

export function ModulesPage() {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const { data: modules = [], isLoading } = useModules(key);
  const users = useUserMap();
  const [editing, setEditing] = useState<Module | 'new' | null>(null);
  const qc = useQueryClient();
  const edit = canEditProject(project);
  const remove = async (m: Module) => {
    if (!confirm(`Delete epic “${m.name}”? Issues are kept.`)) return;
    try {
      await api(`/api/projects/${key}/modules/${m.id}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['modules', key] });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader actions={edit && <Button size="sm" variant="primary" onClick={() => setEditing('new')}><Plus className="size-3.5" /> New epic</Button>}>
        <Crumbs project={project}>Epics</Crumbs>
      </PageHeader>
      <div className="flex-1 overflow-auto p-4 scrollbar-thin">
        {isLoading ? (
          <Spinner />
        ) : !modules.length ? (
          <Empty icon={<Layers3 className="size-10" />} title="No epics yet">Epics group issues by feature or initiative across sprints — e.g. “Retargeting MVP” or “iOS SDK 5”.</Empty>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {modules.map((m) => (
              <div key={m.id} className="group/m rounded-lg border border-zinc-200 p-3 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700">
                <div className="flex items-start gap-2">
                  <Link to={`/p/${key}/epics/${m.id}`} className="min-w-0 flex-1">
                    <div className="truncate font-medium hover:underline">{m.name}</div>
                    {m.description && <div className="mt-0.5 line-clamp-2 text-xs text-zinc-500">{m.description}</div>}
                  </Link>
                  {edit && (
                    <Popover width={160} align="end" trigger={({ toggle }) => <button onClick={toggle} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"><MoreHorizontal className="size-4" /></button>}>
                      {(close) => (
                        <>
                          <MenuItem icon={<Pencil className="size-3.5" />} onClick={() => { close(); setEditing(m); }}>Edit</MenuItem>
                          <MenuItem icon={<Trash2 className="size-3.5" />} danger onClick={() => { close(); remove(m); }}>Delete</MenuItem>
                        </>
                      )}
                    </Popover>
                  )}
                </div>
                <div className="mt-3 flex items-center gap-2 text-xs">
                  <span className={cx('rounded px-1.5 py-0.5 font-medium', MODULE_STATUS[m.status].cls)}>{MODULE_STATUS[m.status].label}</span>
                  {(m.start_date || m.target_date) && <span className="text-zinc-500">{fmtDate(m.start_date)} → {fmtDate(m.target_date)}</span>}
                  <span className="ml-auto">{m.lead_id && <Avatar user={users.get(m.lead_id)} size={18} />}</span>
                </div>
                <div className="mt-2 flex items-center gap-2 text-xs text-zinc-500">
                  <ProgressBar value={m.done} total={m.total} />
                  <span className="shrink-0 tabular-nums">{m.done}/{m.total}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {editing && project && <ModuleModal project={project} module={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ModuleModal({ project, module, onClose }: { project: ProjectDetail; module: Module | null; onClose: () => void }) {
  const { data: users = [] } = useUsers();
  const [f, setF] = useState({ name: module?.name ?? '', description: module?.description ?? '', status: module?.status ?? 'planned', lead_id: module?.lead_id ?? null, start_date: module?.start_date ?? '', target_date: module?.target_date ?? '' });
  const qc = useQueryClient();
  const save = async () => {
    if (!f.name.trim()) return;
    try {
      const body = { ...f, name: f.name.trim(), start_date: f.start_date || null, target_date: f.target_date || null };
      if (module) await api(`/api/projects/${project.key}/modules/${module.id}`, { method: 'PATCH', body });
      else await api(`/api/projects/${project.key}/modules`, { body });
      qc.invalidateQueries({ queryKey: ['modules', project.key] });
      onClose();
    } catch (e) {
      toastError(e);
    }
  };
  const lead = users.find((u) => u.id === f.lead_id);
  return (
    <Modal open onClose={onClose} title={module ? 'Edit epic' : 'New epic'} width={520}>
      <div className="space-y-3 p-4">
        <Field label="Name"><Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Description"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} className="min-h-16 font-sans" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Status">
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as Module['status'] })} className="w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900">
              {Object.entries(MODULE_STATUS).map(([v, s]) => <option key={v} value={v}>{s.label}</option>)}
            </select>
          </Field>
          <Field label="Lead">
            <Popover trigger={({ toggle }) => (
              <button type="button" onClick={toggle} className="flex h-8 w-full items-center gap-2 rounded-md border border-zinc-200 px-2 text-sm dark:border-zinc-700">
                <Avatar user={lead} size={18} /> {lead?.name ?? <span className="text-zinc-400">No lead</span>}
              </button>
            )}>
              {(close) => (
                <SelectMenu
                  options={[{ value: 'none', label: 'No lead' }, ...users.filter((u) => u.active && !u.is_bot).map((u) => ({ value: u.id, label: u.name, icon: <Avatar user={u} size={16} /> }))]}
                  value={f.lead_id ?? 'none'}
                  onChange={(v: string) => { setF({ ...f, lead_id: v === 'none' ? null : v }); close(); }}
                />
              )}
            </Popover>
          </Field>
          <Field label="Start date"><Input type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field label="Target date"><Input type="date" value={f.target_date} onChange={(e) => setF({ ...f, target_date: e.target.value })} /></Field>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={save} disabled={!f.name.trim()}>{module ? 'Save' : 'Create epic'}</Button>
      </div>
    </Modal>
  );
}

export function ModuleDetailPage() {
  const { key, moduleId } = useParams();
  const { data: project } = useProject(key);
  const { data: modules = [], isLoading } = useModules(key);
  const users = useUserMap();
  const m = modules.find((x) => x.id === moduleId);
  if (!isLoading && !m) return <Empty title="Epic not found" />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {m && (
        <div className="flex shrink-0 flex-wrap items-center gap-4 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="min-w-0 flex-1">
            <div className="text-xs text-zinc-500"><Link to={`/p/${key}/epics`} className="hover:underline">Epics</Link></div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-semibold">{m.name}</span>
              <span className={cx('rounded px-1.5 py-0.5 text-xs font-medium', MODULE_STATUS[m.status].cls)}>{MODULE_STATUS[m.status].label}</span>
            </div>
            {m.description && <div className="text-sm text-zinc-500">{m.description}</div>}
          </div>
          <div className="flex items-center gap-4 text-xs text-zinc-500">
            {m.lead_id && <span className="flex items-center gap-1.5"><Avatar user={users.get(m.lead_id)} size={18} /> {users.get(m.lead_id)?.name}</span>}
            {(m.start_date || m.target_date) && <span>{fmtDate(m.start_date)} → {fmtDate(m.target_date)}</span>}
            <span className="flex w-40 items-center gap-2"><ProgressBar value={m.done} total={m.total} /> {m.done}/{m.total}</span>
          </div>
        </div>
      )}
      {moduleId && <IssuesExplorer key={moduleId} projectKey={key} storageKey={`module:${moduleId}`} baseFilters={{ module: moduleId }} createDefaults={{ module_ids: [moduleId] }} title={<Crumbs project={project}>{m?.name ?? 'Epic'}</Crumbs>} />}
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
  const restore = async (i: Issue) => {
    try {
      await api(`/api/issues/${i.key}/archive`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['issues'] });
      toast(`${i.key} restored`);
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader actions={<Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search archived issues" className="h-7 w-56 text-xs" />}>
        <Crumbs project={project}>Archives</Crumbs>
        <span className="text-xs font-normal text-zinc-400">{issues.length}</span>
      </PageHeader>
      <div className="flex-1 overflow-auto scrollbar-thin">
        {isLoading ? (
          <div className="p-4"><Spinner /></div>
        ) : !issues.length ? (
          <Empty icon={<ArchiveRestore className="size-10" />} title="No archived issues">Archive completed or cancelled issues from the issue menu, or enable auto-archive in project settings.</Empty>
        ) : (
          issues.map((i) => (
            <div key={i.id} onClick={() => peek(i.key)} className="flex h-10 cursor-pointer items-center gap-2 border-b border-zinc-100 px-4 text-[13px] hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900">
              <StateIcon category={i.state.category} color={i.state.color} className="size-3.5" />
              <span className="w-20 shrink-0 text-xs text-zinc-500">{i.key}</span>
              <TypeIcon type={i.type} className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">{i.title}</span>
              <span className="text-xs text-zinc-500">archived {i.archived_at ? timeAgo(i.archived_at) : ''}</span>
              {edit && (
                <Button size="sm" onClick={(e) => { e.stopPropagation(); restore(i); }}>
                  <ArchiveRestore className="size-3.5" /> Restore
                </Button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
