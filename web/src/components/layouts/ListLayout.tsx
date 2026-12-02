import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, GitBranch, Plus, Trash2, X } from 'lucide-react';
import { api, useUpdateIssue, type Issue, type ProjectDetail } from '../../api';
import { Button, LabelChip, cx, toast, toastError } from '../../ui';
import { openCreateIssue } from '../CreateIssueModal';
import { AssigneePicker, CyclePicker, DatePicker, EstimatePicker, LabelPicker, PriorityPicker, StatePicker } from '../properties';
import { canEditProject, groupIssues, useIssueProject, type DisplayProps, type Group, type LayoutProps } from './shared';
import { TypeIcon } from '../../ui';

export function ListLayout(props: LayoutProps) {
  const { issues, project, filters, users } = props;
  const groupBy = filters.groupBy ?? 'state';
  const groups = useMemo(
    () => groupIssues(issues, groupBy, project, users, !filters.orderBy || filters.orderBy === 'position'),
    [issues, groupBy, project, users, filters.orderBy],
  );
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastClicked = useRef<string | null>(null);
  const flat = useMemo(() => groups.filter((g) => !collapsed[g.id]).flatMap((g) => g.issues), [groups, collapsed]);

  const toggleSelect = (issue: Issue, shift: boolean) => {
    setSelected((cur) => {
      const next = new Set(cur);
      if (shift && lastClicked.current) {
        const a = flat.findIndex((i) => i.id === lastClicked.current);
        const b = flat.findIndex((i) => i.id === issue.id);
        if (a >= 0 && b >= 0) {
          for (const i of flat.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(i.id);
          return next;
        }
      }
      next.has(issue.id) ? next.delete(issue.id) : next.add(issue.id);
      return next;
    });
    lastClicked.current = issue.id;
  };

  // Hide empty groups when grouping by something with many options, except when grouping by state (Plane shows all).
  const visible = groups.filter((g) => g.issues.length || groupBy === 'state' || groupBy === 'priority');
  return (
    <div className="pb-24">
      {visible.map((g) => (
        <GroupSection
          key={g.id}
          group={g}
          collapsed={!!collapsed[g.id]}
          onToggle={() => setCollapsed((c) => ({ ...c, [g.id]: !c[g.id] }))}
          showHeader={groupBy !== 'none'}
          selected={selected}
          onSelect={toggleSelect}
          {...props}
        />
      ))}
      {!issues.length && <div className="py-16 text-center text-sm text-zinc-500">No issues match these filters.</div>}
      {selected.size > 0 && <BulkBar ids={[...selected]} project={project} onClear={() => setSelected(new Set())} />}
    </div>
  );
}

function GroupSection({ group, collapsed, onToggle, showHeader, selected, onSelect, ...props }: LayoutProps & { group: Group; collapsed: boolean; onToggle: () => void; showHeader: boolean; selected: Set<string>; onSelect: (i: Issue, shift: boolean) => void }) {
  const { project, projectKey, createDefaults } = props;
  const points = group.issues.reduce((a, i) => a + (i.estimate ?? 0), 0);
  return (
    <section>
      {showHeader && (
        <div className="group/h sticky top-0 z-10 flex h-9 items-center gap-2 border-b border-zinc-100 bg-zinc-50/95 px-4 text-[13px] backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/95">
          <button onClick={onToggle} className="text-zinc-400">
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
          {group.icon}
          <span className="font-medium">{group.label}</span>
          <span className="text-zinc-400">{group.issues.length}</span>
          {points > 0 && <span className="text-xs text-zinc-400">· {points} pts</span>}
          {projectKey && canEditProject(project) && group.patchFor && (
            <button onClick={() => openCreateIssue({ projectKey, ...createDefaults, ...group.createValues })} className="ml-auto rounded p-1 text-zinc-400 opacity-0 hover:bg-zinc-200 group-hover/h:opacity-100 dark:hover:bg-zinc-800" title="New issue in this group">
              <Plus className="size-4" />
            </button>
          )}
        </div>
      )}
      {!collapsed && (
        <>
          {group.issues.map((i) => (
            <IssueRow key={`${group.id}:${i.id}`} issue={i} {...props} selected={selected.has(i.id)} anySelected={selected.size > 0} onSelect={onSelect} />
          ))}
          {projectKey && canEditProject(project) && group.patchFor && <QuickAdd projectKey={projectKey} values={{ ...createDefaults, ...group.createValues }} />}
        </>
      )}
    </section>
  );
}

export function IssueRow({ issue, project: explorerProject, display, openPeek, selected, anySelected, onSelect, trailing }: LayoutProps & { issue: Issue; selected?: boolean; anySelected?: boolean; onSelect?: (i: Issue, shift: boolean) => void; trailing?: React.ReactNode }) {
  const project = useIssueProject(issue, explorerProject);
  const update = useUpdateIssue();
  const edit = canEditProject(project) && !issue.archived_at;
  const patch = (p: Record<string, any>) => update.mutate({ key: issue.key, patch: p }, { onError: toastError });
  return (
    <div
      onClick={() => openPeek(issue.key)}
      className={cx('group/r flex h-10 cursor-pointer items-center gap-2 border-b border-zinc-100 px-4 text-[13px] hover:bg-zinc-50 dark:border-zinc-800/70 dark:hover:bg-zinc-900', selected && 'bg-brand-50 dark:bg-brand-600/10')}
    >
      {onSelect && (
        <input
          type="checkbox"
          checked={!!selected}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(issue, e.shiftKey);
          }}
          onChange={() => {}}
          className={cx('size-3.5 shrink-0 accent-brand-600', !anySelected && 'opacity-0 group-hover/r:opacity-100')}
        />
      )}
      {display.priority && <span onClick={(e) => e.stopPropagation()}><PriorityPicker variant="icon" value={issue.priority} onChange={(v) => patch({ priority: v })} disabled={!edit} /></span>}
      {display.key && <span className="w-20 shrink-0 truncate text-xs text-zinc-500">{issue.key}</span>}
      {display.type && <TypeIcon type={issue.type} className="size-3.5 shrink-0" />}
      <span className="min-w-0 flex-1 truncate">{issue.title}</span>
      {display.subIssues && issue.sub_issues.total > 0 && (
        <span className="flex shrink-0 items-center gap-0.5 text-xs text-zinc-500" title="Sub-issues done">
          <GitBranch className="size-3" />
          {issue.sub_issues.done}/{issue.sub_issues.total}
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
        {project ? (
          <>
            {display.labels && issue.label_ids.length > 0 && (
              <span className="hidden max-w-[220px] items-center gap-1 overflow-hidden lg:flex">
                {issue.label_ids.slice(0, 2).map((id) => {
                  const l = project.labels.find((x) => x.id === id);
                  return l ? <LabelChip key={id} label={l} /> : null;
                })}
                {issue.label_ids.length > 2 && <LabelPicker variant="icon" project={project} value={issue.label_ids} onChange={(v) => patch({ label_ids: v })} disabled={!edit} />}
              </span>
            )}
            {display.labels && issue.label_ids.length === 0 && edit && (
              <span className="opacity-0 group-hover/r:opacity-100">
                <LabelPicker variant="icon" project={project} value={issue.label_ids} onChange={(v) => patch({ label_ids: v })} />
              </span>
            )}
            {display.due && (issue.due_date || edit) && <span className={cx(!issue.due_date && 'opacity-0 group-hover/r:opacity-100')}><DatePicker variant="icon" value={issue.due_date} onChange={(v) => patch({ due_date: v })} disabled={!edit} overdueCheck={issue.state.category !== 'completed' && issue.state.category !== 'cancelled'} /></span>}
            {display.estimate && <EstimatePicker variant="icon" project={project} value={issue.estimate} onChange={(v) => patch({ estimate: v })} disabled={!edit} />}
            {display.cycle && <CyclePicker variant="icon" project={project} value={issue.cycle_id} onChange={(v) => patch({ cycle_id: v })} disabled={!edit} />}
            {display.assignee && <AssigneePicker variant="icon" project={project} value={issue.assignee_ids} onChange={(v) => patch({ assignee_ids: v })} disabled={!edit} />}
            <span className="w-32">
              <StatePicker variant="icon" project={project} value={issue.state_id} onChange={(v) => patch({ state_id: v })} disabled={!edit} />
              <span className="ml-1 truncate text-xs text-zinc-500">{issue.state.name}</span>
            </span>
          </>
        ) : (
          <span className="text-xs text-zinc-400">{issue.state.name}</span>
        )}
        {trailing}
      </div>
    </div>
  );
}

export function QuickAdd({ projectKey, values, compact }: { projectKey: string; values: Record<string, any>; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const qc = useQueryClient();
  const submit = async () => {
    if (!title.trim()) return;
    try {
      const body = Object.fromEntries(Object.entries({ ...values, title: title.trim() }).filter(([, v]) => v !== undefined));
      await api(`/api/projects/${projectKey}/issues`, { body });
      setTitle('');
      qc.invalidateQueries({ queryKey: ['issues'] });
    } catch (e) {
      toastError(e);
    }
  };
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className={cx('flex w-full items-center gap-1.5 text-[13px] hover:text-zinc-700 dark:hover:text-zinc-200', compact ? 'rounded-md px-2 py-2 font-medium text-zinc-500 hover:bg-zinc-300/50 dark:text-zinc-400 dark:hover:bg-zinc-800' : 'h-9 px-4 text-zinc-400')}>
        <Plus className="size-3.5" /> Add issue
      </button>
    );
  return (
    <div className={cx('flex items-center gap-2', compact ? 'rounded-md border-2 border-brand-500 bg-white px-2.5 py-2 dark:bg-zinc-800' : 'h-9 border-b border-zinc-100 px-4 dark:border-zinc-800')}>
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') setOpen(false);
        }}
        onBlur={() => !title && setOpen(false)}
        placeholder="Issue title — Enter to add, Esc to close"
        className="flex-1 bg-transparent text-[13px] outline-none"
      />
    </div>
  );
}

function BulkBar({ ids, project, onClear }: { ids: string[]; project?: ProjectDetail; onClear: () => void }) {
  const qc = useQueryClient();
  const bulk = async (patch: Record<string, any>) => {
    try {
      await api('/api/issues/bulk', { body: { ids, patch } });
      qc.invalidateQueries({ queryKey: ['issues'] });
      toast(`Updated ${ids.length} issue${ids.length > 1 ? 's' : ''}`);
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async () => {
    if (!confirm(`Delete ${ids.length} issue(s)? This cannot be undone.`)) return;
    let failed = 0;
    for (const id of ids) await api(`/api/issues/${id}`, { method: 'DELETE' }).catch(() => failed++);
    qc.invalidateQueries({ queryKey: ['issues'] });
    if (failed) toastError(`${failed} issue(s) could not be deleted`);
    onClear();
  };
  return (
    <div className="fixed bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
      <span className="pr-2 text-sm font-medium">{ids.length} selected</span>
      {project && <StatePicker project={project} value="" onChange={(v) => bulk({ state_id: v })} />}
      <PriorityPicker value="none" onChange={(v) => bulk({ priority: v })} />
      <AssigneePicker project={project} value={[]} onChange={(v) => bulk({ assignee_ids: v })} />
      {project && (
        <>
          <LabelPicker project={project} value={[]} onChange={(v) => bulk({ label_ids: v })} />
          <CyclePicker project={project} value={null} onChange={(v) => bulk({ cycle_id: v })} />
          <EstimatePicker project={project} value={null} onChange={(v) => bulk({ estimate: v })} />
        </>
      )}
      <Button size="sm" variant="ghost" onClick={remove} title="Delete">
        <Trash2 className="size-3.5 text-red-600" />
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear} title="Clear selection">
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

export type { DisplayProps };
