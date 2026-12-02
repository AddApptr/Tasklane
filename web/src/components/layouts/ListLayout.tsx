import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCorners,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Archive, ChevronDown, ChevronRight, FolderInput, GitBranch, Plus, Trash2, X } from 'lucide-react';
import { api, useProjects, useUpdateIssue, type Issue, type Project, type ProjectDetail } from '../../api';
import { Button, Modal, Popover, SelectMenu, Spinner, cx, toast, toastError } from '../../ui';
import { openCreateIssue } from '../CreateIssueModal';
import { AssigneePicker, CyclePicker, DatePicker, EstimatePicker, EpicPicker, LabelPicker, PriorityPicker, StatePicker } from '../properties';
import { canEditProject, groupIssues, useIssueProject, type DisplayProps, type Group, type LayoutProps } from './shared';
import { TypeIcon } from '../../ui';

const rowId = (groupId: string, issueId: string) => `${groupId}::${issueId}`;
const parseRow = (id: string) => {
  const i = id.indexOf('::');
  return i < 0 ? null : { groupId: id.slice(0, i), issueId: id.slice(i + 2) };
};
/** Same drop-target rule as the board: the row (else the group) under the pointer, then overlap, then nearest corners. */
const dropTarget: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  if (within.length) return within;
  const overlapping = rectIntersection(args);
  return overlapping.length ? overlapping : closestCorners(args);
};

export function ListLayout(props: LayoutProps) {
  const { issues, project, filters, users, sources } = props;
  const groupBy = filters.groupBy ?? 'state';
  const manual = !filters.orderBy || filters.orderBy === 'position';
  const groups = useMemo(
    () => groupIssues(issues, groupBy, project, users, manual, sources),
    [issues, groupBy, project, users, manual, sources],
  );
  // Folded groups are remembered per screen and grouping in this browser, so e.g. a closed Done group stays closed.
  const foldKey = props.storageKey ? `tl-list-folded:${props.storageKey}:${groupBy}` : null;
  const [folds, setFolds] = useState<{ key: string | null; map: Record<string, boolean> }>(() => ({ key: foldKey, map: readFolded(foldKey) }));
  // Switching the grouping swaps in that grouping's own remembered set.
  const collapsed = folds.key === foldKey ? folds.map : readFolded(foldKey);
  if (folds.key !== foldKey) setFolds({ key: foldKey, map: collapsed });
  const toggleGroup = (id: string) => {
    const map = { ...collapsed, [id]: !collapsed[id] };
    setFolds({ key: foldKey, map });
    if (!foldKey) return;
    try {
      const ids = Object.keys(map).filter((k) => map[k]);
      if (ids.length) localStorage.setItem(foldKey, JSON.stringify(ids));
      else localStorage.removeItem(foldKey);
    } catch {}
  };
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastClicked = useRef<string | null>(null);
  const flat = useMemo(() => groups.filter((g) => !collapsed[g.id]).flatMap((g) => g.issues), [groups, collapsed]);

  const toggleSelect = (issue: Issue, shift: boolean) => {
    // Read the anchor now: the state updater below runs later, after lastClicked already points at this row.
    const anchor = lastClicked.current;
    lastClicked.current = issue.id;
    const a = shift && anchor ? flat.findIndex((i) => i.id === anchor) : -1;
    const b = flat.findIndex((i) => i.id === issue.id);
    setSelected((cur) => {
      const next = new Set(cur);
      if (a >= 0 && b >= 0) {
        // Shift-click: select everything between the last clicked row and this one.
        for (const i of flat.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(i.id);
        return next;
      }
      next.has(issue.id) ? next.delete(issue.id) : next.add(issue.id);
      return next;
    });
  };

  // Drag & drop, as on the board and the sprint planning view: dropping a row on another row places it there (manual
  // order), dropping it into another group also sets that group's value (state, priority, assignee, …). Dragging a
  // ticked row takes the rest of the selection along, in their on-screen order.
  const update = useUpdateIssue();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const editable = project ? canEditProject(project) : [...(sources?.values() ?? [])].some(canEditProject);
  // On an aggregated list each row is draggable only if the viewer can edit its own project.
  const canDrag = (i: Issue) => editable && !i.archived_at && (!!project || canEditProject(sources?.get(i.project_key)));
  const [active, setActive] = useState<{ issue: Issue; groupId: string; count: number } | null>(null);
  const [overGroup, setOverGroup] = useState<string | null>(null);
  // Only rows on screen count: a selection never drags issues a filter or a folded group has hidden.
  const movingFor = (issue: Issue) => {
    if (!selected.has(issue.id)) return [issue];
    const seen = new Set<string>();
    return flat.filter((i) => selected.has(i.id) && canDrag(i) && !seen.has(i.id) && seen.add(i.id));
  };

  const onStart = (e: DragStartEvent) => {
    const r = parseRow(String(e.active.id));
    const issue = r && issues.find((i) => i.id === r.issueId);
    if (issue && r) setActive({ issue, groupId: r.groupId, count: movingFor(issue).length });
  };
  const onOver = (e: DragOverEvent) => {
    const id = e.over ? String(e.over.id) : null;
    setOverGroup(id ? (parseRow(id)?.groupId ?? id.replace(/^grp:/, '')) : null);
  };
  const onEnd = async (e: DragEndEvent) => {
    setActive(null);
    setOverGroup(null);
    const from = parseRow(String(e.active.id));
    if (!from || !e.over) return;
    const overId = String(e.over.id);
    const overRow = parseRow(overId);
    const toGroup = groups.find((g) => g.id === (overRow ? overRow.groupId : overId.replace(/^grp:/, '')));
    const issue = issues.find((i) => i.id === from.issueId);
    if (!toGroup?.patchFor || !issue) return;
    const moving = movingFor(issue);
    const movingIds = new Set(moving.map((i) => i.id));
    // Each moved issue leaves the group it is shown in (matters for assignee/label groups, where patchFor swaps that value).
    const groupOf = (i: Issue) => (i.id === issue.id ? from.groupId : (groups.find((g) => g.id === from.groupId && g.issues.some((x) => x.id === i.id)) ?? groups.find((g) => g.issues.some((x) => x.id === i.id)))?.id);

    // Where in the target group the moved block lands: before the row dropped on, or after it when dragging downwards
    // within the same group; at the end when dropped on the group itself.
    let positions: (number | undefined)[] = moving.map(() => undefined);
    if (manual) {
      const rest = toGroup.issues.filter((i) => !movingIds.has(i.id));
      let idx = rest.length;
      if (overRow && !movingIds.has(overRow.issueId)) {
        const overIdx = rest.findIndex((i) => i.id === overRow.issueId);
        if (overIdx >= 0) {
          const origIdx = toGroup.issues.findIndex((i) => i.id === issue.id);
          const overOrig = toGroup.issues.findIndex((i) => i.id === overRow.issueId);
          idx = toGroup.id === from.groupId && origIdx >= 0 && origIdx < overOrig ? overIdx + 1 : overIdx;
        }
      } else if (overRow) {
        // Dropped on one of the moved rows themselves: nothing to reorder.
        idx = -1;
      }
      if (idx >= 0) {
        const before = rest[idx - 1];
        const after = rest[idx];
        const lo = before ? before.position : after ? after.position - moving.length - 1 : 0;
        const hi = after ? after.position : lo + moving.length + 1;
        positions = moving.map((_, k) => lo + ((hi - lo) * (k + 1)) / (moving.length + 1));
      }
    }

    const patches = moving
      .map((i, k) => {
        const fromGroup = groupOf(i);
        const patch: Record<string, any> = fromGroup !== toGroup.id ? toGroup.patchFor!(i, fromGroup) : {};
        if (positions[k] !== undefined && (positions[k] !== i.position || Object.keys(patch).length)) patch.position = positions[k];
        return { issue: i, patch, groupChange: fromGroup !== toGroup.id };
      })
      .filter((p) => Object.keys(p.patch).length);
    // A state group another project lacks (aggregated lists) gives an empty patch: say so instead of doing nothing.
    const missing = moving.filter((i) => groupOf(i) !== toGroup.id && !Object.keys(toGroup.patchFor!(i, groupOf(i))).length);
    if (missing.length) toast(`${[...new Set(missing.map((i) => i.project_key))].join(', ')} has no “${toGroup.label}” state`);
    if (!patches.length) return;
    if (patches.length === 1) return update.mutate({ key: patches[0].issue.key, patch: patches[0].patch }, { onError: toastError });
    const results = await Promise.allSettled(patches.map((p) => update.mutateAsync({ key: p.issue.key, patch: p.patch })));
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) toastError(`${failed} of ${patches.length} issues could not be moved`);
    else if (patches.some((p) => p.groupChange)) toast(`Moved ${patches.length} issues to ${toGroup.label}`);
  };

  // Hide empty groups when grouping by something with many options, except when grouping by state (Plane shows all).
  // Cross-project lists keep hiding empty state groups (the union of every project's states). While dragging, every
  // group a row can be dropped into is shown.
  const visible = groups.filter((g) => g.issues.length || (groupBy === 'state' && !!project) || groupBy === 'priority' || (active && g.patchFor));
  return (
    <DndContext sensors={sensors} collisionDetection={dropTarget} onDragStart={onStart} onDragOver={onOver} onDragEnd={onEnd} onDragCancel={() => { setActive(null); setOverGroup(null); }}>
      <div className="pb-24">
        {visible.map((g) => (
          <GroupSection
            key={g.id}
            group={g}
            collapsed={!!collapsed[g.id]}
            onToggle={() => toggleGroup(g.id)}
            showHeader={groupBy !== 'none'}
            selected={selected}
            onSelect={toggleSelect}
            canDrag={canDrag}
            droppable={editable && !!g.patchFor}
            dropHover={!!active && overGroup === g.id && !!g.patchFor && groupBy !== 'none'}
            dragging={active ? (active.count > 1 && selected.has(active.issue.id) ? selected : new Set([active.issue.id])) : null}
            {...props}
          />
        ))}
        {!issues.length && <div className="py-16 text-center text-sm text-zinc-500">No issues match these filters.</div>}
        {selected.size > 0 && <BulkBar ids={[...selected]} project={project} onClear={() => setSelected(new Set())} />}
      </div>
      <DragOverlay dropAnimation={null}>
        {active && (
          <div className="relative cursor-grabbing bg-white shadow-lg ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-700">
            <IssueRow issue={active.issue} {...props} selected={selected.has(active.issue.id)} />
            {active.count > 1 && <span className="absolute -top-2 right-4 rounded-full bg-brand-600 px-1.5 text-[11px] font-medium text-white shadow">{active.count} issues</span>}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function readFolded(key: string | null): Record<string, boolean> {
  if (!key) return {};
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? Object.fromEntries(v.map((id) => [String(id), true])) : {};
  } catch {
    return {};
  }
}

function GroupSection({ group, collapsed, onToggle, showHeader, selected, onSelect, canDrag, droppable, dropHover, dragging, ...props }: LayoutProps & { group: Group; collapsed: boolean; onToggle: () => void; showHeader: boolean; selected: Set<string>; onSelect: (i: Issue, shift: boolean) => void; canDrag: (i: Issue) => boolean; droppable: boolean; /** A dragged row is over this group: it is where the drop will land. */ dropHover: boolean; /** Ids being dragged right now. */ dragging: Set<string> | null }) {
  const { project, projectKey, createDefaults } = props;
  const points = group.issues.reduce((a, i) => a + (i.estimate ?? 0), 0);
  // The whole section (header included) is a drop target, so a row can also be dropped on a folded or empty group.
  const { setNodeRef } = useDroppable({ id: `grp:${group.id}`, disabled: !droppable });
  return (
    <section ref={setNodeRef} className={cx(dropHover && 'bg-brand-50/60 ring-2 ring-inset ring-brand-500 dark:bg-brand-600/10')}>
      {showHeader && (
        <div className={cx('group/h sticky top-0 z-10 flex h-9 items-center gap-2 border-b border-zinc-100 bg-zinc-50/95 px-4 text-[13px] backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/95', dropHover && '!bg-brand-50 dark:!bg-brand-600/20')}>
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
          <SortableContext items={group.issues.map((i) => rowId(group.id, i.id))} strategy={verticalListSortingStrategy} disabled={!droppable}>
            {group.issues.map((i) => (
              <SortableRow key={`${group.id}:${i.id}`} id={rowId(group.id, i.id)} disabled={!droppable || !canDrag(i)} lifted={!!dragging?.has(i.id)}>
                <IssueRow issue={i} {...props} selected={selected.has(i.id)} anySelected={selected.size > 0} onSelect={onSelect} />
              </SortableRow>
            ))}
          </SortableContext>
          {projectKey && canEditProject(project) && group.patchFor && <QuickAdd projectKey={projectKey} values={{ ...createDefaults, ...group.createValues }} />}
        </>
      )}
    </section>
  );
}

/** A list row as a drag source and drop target. Rows being dragged stay in place, faded, until the drop. */
function SortableRow({ id, disabled, lifted, children }: { id: string; disabled: boolean; lifted: boolean; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id, disabled });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} {...attributes} {...listeners} className={cx(lifted && 'opacity-40')}>
      {children}
    </div>
  );
}

export function IssueRow({ issue, project: explorerProject, display, filters, openPeek, selected, anySelected, onSelect, trailing }: LayoutProps & { issue: Issue; selected?: boolean; anySelected?: boolean; onSelect?: (i: Issue, shift: boolean) => void; trailing?: React.ReactNode }) {
  const project = useIssueProject(issue, explorerProject);
  const update = useUpdateIssue();
  const edit = canEditProject(project) && !issue.archived_at;
  const patch = (p: Record<string, any>) => update.mutate({ key: issue.key, patch: p }, { onError: toastError });
  // Grouped by state, the group header already names the state; the row only keeps the icon (still the picker).
  const showStateName = (filters.groupBy ?? 'state') !== 'state';
  // The parent is shown only when it is an epic, wherever that epic lives. Not on an epic's own page, where every row has the same one.
  const epicSlot = display.epic && !filters.parent;
  const inEpic = epicSlot && !!issue.parent?.is_epic;
  // Parent is a plain issue (e.g. a task under a sub-task): the epic comes from further up the chain. Picking an epic
  // here makes it the parent instead, which takes the issue out of that parent, so it asks first. Sub-tasks stay put.
  const viaParent = epicSlot && !!issue.parent && !issue.parent.is_epic && !issue.type?.is_epic ? issue.parent : null;
  const isSubtask = !!project?.types.find((t) => t.id === issue.type_id)?.is_subtask;
  const replaceParent = (epicId: string | null) => {
    if (!viaParent || epicId === (issue.inherited_epic?.id ?? null)) return;
    const ok = confirm(epicId ? `Put ${issue.key} directly under this epic? It is taken out of ${viaParent.key}.` : `Take ${issue.key} out of ${viaParent.key}? It then has no epic.`);
    if (ok) patch({ parent_id: epicId });
  };
  return (
    <div
      onClick={() => openPeek(issue.key)}
      className={cx('group/r flex h-10 cursor-pointer items-center gap-2 border-b border-zinc-100 px-4 text-[13px] hover:bg-zinc-50 dark:border-zinc-800/70 dark:hover:bg-zinc-900', selected && 'bg-brand-50 dark:bg-brand-600/10')}
    >
      {onSelect && (
        <input
          type="checkbox"
          checked={!!selected}
          // Not a drag handle: a press on the checkbox must never start dragging the row.
          onPointerDown={(e) => e.stopPropagation()}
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
                <LabelPicker compact={2} project={project} value={issue.label_ids} onChange={(v) => patch({ label_ids: v })} disabled={!edit} />
              </span>
            )}
            {display.labels && issue.label_ids.length === 0 && edit && (
              <span className="hidden lg:block">
                <LabelPicker variant="icon" project={project} value={issue.label_ids} onChange={(v) => patch({ label_ids: v })} />
              </span>
            )}
            {inEpic && (
              <span className="hidden lg:block">
                <EpicPicker project={project} value={issue.parent_id} current={issue.parent ?? undefined} onChange={(v) => patch({ parent_id: v })} disabled={!edit} />
              </span>
            )}
            {viaParent && issue.inherited_epic && (
              <span className="hidden lg:block">
                <EpicPicker project={project} value={issue.inherited_epic.id} current={issue.inherited_epic} via={viaParent.key} onChange={replaceParent} disabled={!edit || isSubtask} />
              </span>
            )}
            {viaParent && !issue.inherited_epic && edit && !isSubtask && project.types.some((t) => t.is_epic) && (
              <span className="hidden lg:block">
                <EpicPicker variant="icon" project={project} value={null} onChange={replaceParent} />
              </span>
            )}
            {/* No epic yet: the bare icon is the placeholder. Not for epics themselves, nor for sub-issues (their parent is not an epic). */}
            {epicSlot && !issue.parent_id && !issue.type?.is_epic && edit && project.types.some((t) => t.is_epic) && (
              <span className="hidden lg:block">
                <EpicPicker variant="icon" project={project} value={null} onChange={(v) => patch({ parent_id: v })} />
              </span>
            )}
            {display.due && (issue.due_date || edit) && <span className={cx(!issue.due_date && 'opacity-0 group-hover/r:opacity-100')}><DatePicker variant="icon" value={issue.due_date} onChange={(v) => patch({ due_date: v })} disabled={!edit} overdueCheck={issue.state.category !== 'completed' && issue.state.category !== 'cancelled'} /></span>}
            {display.estimate && <EstimatePicker variant="icon" project={project} value={issue.estimate} onChange={(v) => patch({ estimate: v })} disabled={!edit} />}
            {display.cycle && <CyclePicker variant="icon" project={project} value={issue.cycle_id} onChange={(v) => patch({ cycle_id: v })} disabled={!edit} />}
            {display.assignee && <AssigneePicker variant="icon" project={project} value={issue.assignee_ids} onChange={(v) => patch({ assignee_ids: v })} disabled={!edit} />}
            <span className={cx('flex items-center', showStateName && 'w-32')}>
              <StatePicker variant="icon" project={project} value={issue.state_id} onChange={(v) => patch({ state_id: v })} disabled={!edit} />
              {showStateName && <span className="ml-1 truncate text-xs text-zinc-500">{issue.state.name}</span>}
            </span>
          </>
        ) : (
          showStateName && <span className="text-xs text-zinc-400">{issue.state.name}</span>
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
      const body = Object.fromEntries(Object.entries({ priority: 'medium', ...values, title: title.trim() }).filter(([, v]) => v !== undefined));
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

/** Floating toolbar for a multi-selection: shared by the list layout and the sprint planning view. */
export function BulkBar({ ids, project, onClear }: { ids: string[]; project?: ProjectDetail; onClear: () => void }) {
  const qc = useQueryClient();
  const bulk = async (patch: Record<string, any>) => {
    try {
      await api('/api/issues/bulk', { body: { ids, patch } });
      qc.invalidateQueries({ queryKey: ['issues'] });
      qc.invalidateQueries({ queryKey: ['epics'] });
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
  // Only closed issues can be archived (the server refuses the rest), so a mixed selection archives what it can and says how many were left.
  const archive = async () => {
    let done = 0;
    for (const id of ids) await api(`/api/issues/${id}/archive`, { method: 'POST', body: {} }).then(() => done++, () => {});
    qc.invalidateQueries({ queryKey: ['issues'] });
    qc.invalidateQueries({ queryKey: ['epics'] });
    const skipped = ids.length - done;
    const note = skipped ? `${skipped} skipped: only Done or Cancelled issues can be archived` : '';
    if (done) toast(`Archived ${done} issue${done > 1 ? 's' : ''}${note ? ` (${note})` : ''}`);
    else toastError(`Nothing archived (${note})`);
    if (done) onClear();
  };
  return (
    <div className="fixed bottom-6 left-1/2 z-20 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3 py-2 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
      <span className="pr-2 text-sm font-medium">{ids.length} selected</span>
      {project && <StatePicker project={project} value="" onChange={(v) => bulk({ state_id: v })} />}
      <PriorityPicker value="none" onChange={(v) => bulk({ priority: v })} />
      <AssigneePicker project={project} value={[]} onChange={(v) => bulk({ assignee_ids: v })} />
      {project && (
        <>
          <LabelPicker project={project} value={[]} onChange={(v) => bulk({ label_ids: v })} />
          <CyclePicker project={project} value={null} onChange={(v) => bulk({ cycle_id: v })} />
          <EstimatePicker project={project} value={null} onChange={(v) => bulk({ estimate: v })} />
          {/* Parent: move the selected issues into an epic, or out of theirs ("No epic"). */}
          <EpicPicker project={project} value={undefined} onChange={(v) => bulk({ parent_id: v })} />
        </>
      )}
      <MoveToProject ids={ids} onDone={onClear} />
      <Button size="sm" variant="ghost" onClick={archive} title="Archive (Done or Cancelled issues)">
        <Archive className="size-3.5" />
      </Button>
      <Button size="sm" variant="ghost" onClick={remove} title="Delete">
        <Trash2 className="size-3.5 text-red-600" />
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear} title="Clear selection">
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

/**
 * Move (migrate) the selected issues to another project, where they get new keys. Asks first: the keys change and
 * the sprint stays behind.
 */
function MoveToProject({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const qc = useQueryClient();
  const { data: projects = [] } = useProjects();
  const [target, setTarget] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  // Aggregated boards hold no issues of their own, so they are not a destination.
  const options = projects.filter((p) => !p.archived && !p.source_project_ids && p.my_role && p.my_role !== 'viewer');
  const plural = `${ids.length} issue${ids.length === 1 ? '' : 's'}`;
  const move = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const moved = await api<Issue[]>('/api/issues/bulk-move', { body: { ids, project: target.key } });
      toast(`Moved ${moved.length} issue${moved.length === 1 ? '' : 's'} to ${target.name}`);
      setTarget(null);
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      for (const k of ['issues', 'issue', 'epics', 'project', 'projects']) qc.invalidateQueries({ queryKey: [k] });
    }
  };
  return (
    <>
      <Popover width={280} trigger={({ toggle }) => (
        <Button size="sm" variant="ghost" onClick={toggle} title="Move to another project">
          <FolderInput className="size-3.5" />
        </Button>
      )}>
        {(close) => (
          <SelectMenu
            options={options.map((p) => ({ value: p.key, label: p.name, hint: p.key }))}
            value={null}
            onChange={(k: string) => {
              close();
              setTarget(options.find((p) => p.key === k) ?? null);
            }}
            placeholder="Move to project…"
          />
        )}
      </Popover>
      <Modal open={!!target} onClose={() => !busy && setTarget(null)} width={460} title={`Move ${plural} to ${target?.name ?? ''}?`}>
        <div className="space-y-4 p-4 text-sm">
          <p className="text-zinc-600 dark:text-zinc-300">
            Each issue gets a new <span className="font-medium">{target?.key}</span> key; the old keys stop working. Comments, activity, attachments, worklogs, links and the epic come along, and state, type and labels are matched by name. Sprints and modules stay behind.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setTarget(null)} disabled={busy}>Cancel</Button>
            <Button variant="primary" onClick={move} disabled={busy}>
              {busy && <Spinner className="size-3.5" />} Move {plural}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

export type { DisplayProps };
