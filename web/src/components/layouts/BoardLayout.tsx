import { useMemo, useState } from 'react';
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
import { CalendarDays, GitBranch, Plus } from 'lucide-react';
import { useUpdateIssue, type Issue, type ProjectDetail } from '../../api';
import { AvatarStack, EpicChip, PriorityIcon, TypeIcon, cx, estimateLabel, fmtDate, toast, toastError } from '../../ui';
import { openCreateIssue } from '../CreateIssueModal';
import { QuickAdd } from './ListLayout';
import { canEditProject, groupIssues, midpoint, useIssueProject, type Group, type LayoutProps } from './shared';

const cardId = (groupId: string, issueId: string) => `${groupId}::${issueId}`;
/**
 * Drop target = whatever the pointer is over (a card, else its column), then rect overlap, then nearest corners.
 * Plain `closestCorners` sums corner distances, so a card in the neighbouring column at the same height beats a
 * tall, sparsely filled column: drops meant for "Done" landed back in the source column (and drops inside "Done"
 * could pull a card back out) whenever the two columns sat side by side, as on the aggregated sprint board.
 */
const dropTarget: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  if (within.length) return within;
  const overlapping = rectIntersection(args);
  return overlapping.length ? overlapping : closestCorners(args);
};

const parseCard = (id: string) => {
  const i = id.indexOf('::');
  return i < 0 ? null : { groupId: id.slice(0, i), issueId: id.slice(i + 2) };
};

export function BoardLayout(props: LayoutProps) {
  const { issues, project, filters, users, projectKey, createDefaults, sources } = props;
  const groupBy = filters.groupBy && filters.groupBy !== 'none' ? filters.groupBy : 'state';
  const manual = !filters.orderBy || filters.orderBy === 'position';
  const groups = useMemo(() => groupIssues(issues, groupBy, project, users, manual, sources), [issues, groupBy, project, users, manual, sources]);
  const [active, setActive] = useState<{ issue: Issue; groupId: string } | null>(null);
  // The column the dragged card is over right now, whether the pointer is on the column itself or on one of its cards.
  const [overGroup, setOverGroup] = useState<string | null>(null);
  const update = useUpdateIssue();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const editable = project ? canEditProject(project) : [...(sources?.values() ?? [])].some(canEditProject);
  // On an aggregated board each card is draggable only if the viewer can edit its own project.
  const canDrag = (i: Issue) => editable && (!!project || canEditProject(sources?.get(i.project_key)));

  const onStart = (e: DragStartEvent) => {
    const c = parseCard(String(e.active.id));
    const issue = c && issues.find((i) => i.id === c.issueId);
    if (issue && c) setActive({ issue, groupId: c.groupId });
  };

  const onOver = (e: DragOverEvent) => {
    const id = e.over ? String(e.over.id) : null;
    setOverGroup(id ? (parseCard(id)?.groupId ?? id.replace(/^col:/, '')) : null);
  };

  const onEnd = (e: DragEndEvent) => {
    setActive(null);
    setOverGroup(null);
    const from = parseCard(String(e.active.id));
    if (!from || !e.over) return;
    const overId = String(e.over.id);
    const overCard = parseCard(overId);
    const toGroupId = overCard ? overCard.groupId : overId.replace(/^col:/, '');
    const toGroup = groups.find((g) => g.id === toGroupId);
    const issue = issues.find((i) => i.id === from.issueId);
    if (!toGroup || !issue || !toGroup.patchFor) return;

    const patch: Record<string, any> = toGroup.id !== from.groupId ? toGroup.patchFor(issue, from.groupId) : {};
    if (toGroup.id !== from.groupId && !Object.keys(patch).length) return toast(`${issue.project_key} has no “${toGroup.label}” state`);
    if (manual) {
      const list = toGroup.issues.filter((i) => i.id !== issue.id);
      let idx = list.length;
      if (overCard) {
        const overIdx = list.findIndex((i) => i.id === overCard.issueId);
        if (overIdx >= 0) {
          // Dropping onto a card below the dragged one (same column) inserts after it.
          const sameCol = toGroup.id === from.groupId;
          const origIdx = toGroup.issues.findIndex((i) => i.id === issue.id);
          const overOrig = toGroup.issues.findIndex((i) => i.id === overCard.issueId);
          idx = sameCol && origIdx < overOrig ? overIdx + 1 : overIdx;
        }
      }
      const pos = midpoint(list[idx - 1], list[idx]);
      if (pos !== issue.position || Object.keys(patch).length) patch.position = pos;
    }
    if (Object.keys(patch).length) update.mutate({ key: issue.key, patch }, { onError: toastError });
  };

  return (
    <DndContext sensors={sensors} collisionDetection={dropTarget} onDragStart={onStart} onDragOver={onOver} onDragEnd={onEnd} onDragCancel={() => { setActive(null); setOverGroup(null); }}>
      {/* Columns share the available width equally (Jira-style) and fall back to horizontal scroll below their min width. */}
      <div className="flex h-full gap-2 overflow-x-auto px-4 pb-4 pt-3 scrollbar-thin">
        {groups.map((g) => (
          <Column key={g.id} group={g} {...props} dropHover={!!active && overGroup === g.id && !!g.patchFor} canDrag={canDrag} editable={editable && !!g.patchFor} onAdd={projectKey && editable && g.patchFor ? () => openCreateIssue({ projectKey, ...createDefaults, ...g.createValues }) : undefined} />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{active && <Card issue={active.issue} {...props} overlay />}</DragOverlay>
    </DndContext>
  );
}

function Column({ group, editable, canDrag, onAdd, dropHover, ...props }: LayoutProps & { group: Group; editable: boolean; canDrag: (i: Issue) => boolean; onAdd?: () => void; /** A dragged card is over this column: it is where the drop will land. */ dropHover: boolean }) {
  const { setNodeRef } = useDroppable({ id: `col:${group.id}`, disabled: !editable });
  const points = group.issues.reduce((a, i) => a + (i.estimate ?? 0), 0);
  return (
    <div
      className={cx(
        'flex min-w-[272px] flex-1 basis-0 flex-col rounded-lg bg-[#f1f2f4] transition-colors dark:bg-zinc-900',
        // On a project background the columns turn translucent so the image/gradient shows through (Jira-style).
        '[[data-board-bg]_&]:bg-[#f1f2f4]/85 [[data-board-bg]_&]:shadow-sm [[data-board-bg]_&]:backdrop-blur-md dark:[[data-board-bg]_&]:bg-zinc-900/80',
        // Forced over the base and project-background colours above, which would otherwise win.
        dropHover && '!bg-brand-50 ring-2 ring-inset ring-brand-500 dark:!bg-brand-600/20',
      )}
    >
      <div className="group/c flex h-11 shrink-0 items-center gap-2 px-3">
        {group.icon && <span className="flex shrink-0 items-center">{group.icon}</span>}
        <span className="truncate text-xs font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-300">{group.label}</span>
        <span className="rounded-full bg-zinc-300/60 px-1.5 text-[11px] font-semibold leading-[18px] text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">{group.issues.length}</span>
        {points > 0 && (
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400" title="Story points in this column">
            {points} pts
          </span>
        )}
        {onAdd && (
          <button onClick={onAdd} title="Create issue" className="ml-auto rounded p-1 text-zinc-500 opacity-0 hover:bg-zinc-300/60 hover:text-zinc-800 group-hover/c:opacity-100 dark:hover:bg-zinc-700 dark:hover:text-zinc-100">
            <Plus className="size-4" />
          </button>
        )}
      </div>
      <div ref={setNodeRef} className="flex min-h-24 flex-1 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5 scrollbar-thin">
        <SortableContext items={group.issues.map((i) => cardId(group.id, i.id))} strategy={verticalListSortingStrategy} disabled={!editable}>
          {group.issues.map((i) => (
            <SortableCard key={i.id} id={cardId(group.id, i.id)} issue={i} disabled={!editable || !canDrag(i)} {...props} />
          ))}
        </SortableContext>
        {props.projectKey && editable && <QuickAdd compact projectKey={props.projectKey} values={{ ...props.createDefaults, ...group.createValues }} />}
      </div>
    </div>
  );
}

function SortableCard({ id, disabled, ...props }: LayoutProps & { id: string; issue: Issue; disabled: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} {...attributes} {...listeners} className={cx('rounded-md', isDragging && 'bg-zinc-300/50 dark:bg-zinc-800 [&>*]:invisible')}>
      <Card {...props} />
    </div>
  );
}

const chip = 'inline-flex h-5 items-center gap-1 rounded px-1.5 text-[11px] font-semibold';

function Card({ issue, project: explorerProject, display, openPeek, users, overlay }: LayoutProps & { issue: Issue; overlay?: boolean }) {
  const project = useIssueProject(issue, explorerProject);
  const assignees = issue.assignee_ids.map((id) => users.find((u) => u.id === id));
  const done = ['completed', 'cancelled'].includes(issue.state.category);
  const overdue = issue.due_date && issue.due_date < new Date().toISOString().slice(0, 10) && !done;
  const labels = display.labels && project ? issue.label_ids.slice(0, 3).map((id) => project.labels.find((x) => x.id === id)).filter((l) => !!l) : [];
  const cycle = display.cycle && issue.cycle_id && project ? project.cycles.find((c) => c.id === issue.cycle_id)?.name : undefined;
  // A parent that is an epic shows as a chip in the epic's colour beside the labels.
  // A sub-issue (parent not an epic) shows the epic inherited further up the chain, dimmed.
  const epic = issue.parent?.is_epic ? issue.parent : (issue.inherited_epic ?? null);
  const via = epic && !issue.parent?.is_epic ? issue.parent?.key : undefined;
  return (
    <div
      onClick={() => openPeek(issue.key)}
      className={cx(
        'group/card cursor-pointer rounded-md bg-white px-3 pb-2.5 pt-3 text-sm text-zinc-800 shadow-[0_1px_1px_rgba(9,30,66,0.25),0_0_1px_rgba(9,30,66,0.31)] transition-colors hover:bg-[#f7f8f9] dark:bg-zinc-800 dark:text-zinc-100 dark:shadow-[0_1px_1px_rgba(0,0,0,0.5),0_0_1px_rgba(255,255,255,0.12)] dark:hover:bg-[#33333a]',
        overlay && 'rotate-2 cursor-grabbing shadow-[0_8px_16px_-4px_rgba(9,30,66,0.25),0_0_1px_rgba(9,30,66,0.31)]',
      )}
    >
      {/* Any other parent (a sub-task's story) stays a quiet line above the title. */}
      {issue.parent && !issue.parent.is_epic && <div className="mb-1 truncate text-[11px] font-medium text-zinc-500 dark:text-zinc-400">{issue.parent.title}</div>}
      <div className={cx('line-clamp-3 break-words leading-5', done && 'text-zinc-500 dark:text-zinc-400')}>{issue.title}</div>

      {(labels.length > 0 || cycle || (epic && display.epic)) && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {epic && display.epic && (
            <EpicChip epic={epic} via={via} className="h-5 max-w-[180px]" />
          )}
          {labels.map((l) => (
            <span key={l!.id} className={cx(chip, 'max-w-[160px] uppercase tracking-wide')} style={{ background: `${l!.color}26`, color: l!.color }} title={l!.name}>
              <span className="truncate">{l!.name}</span>
            </span>
          ))}
          {cycle && <span className={cx(chip, 'max-w-[160px] bg-zinc-100 text-zinc-600 dark:bg-zinc-700 dark:text-zinc-300')}><span className="truncate">{cycle}</span></span>}
        </div>
      )}

      <div className="mt-2.5 flex items-center gap-1.5">
        {display.type && <TypeIcon type={issue.type} className="size-4 shrink-0" />}
        {display.key && <span className={cx('truncate text-xs font-semibold text-zinc-600 dark:text-zinc-400', done && 'line-through decoration-zinc-400')}>{issue.key}</span>}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {display.due && issue.due_date && (
            <span className={cx(chip, overdue ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-700 dark:text-zinc-300')} title="Due date">
              <CalendarDays className="size-3" />
              {fmtDate(issue.due_date)}
            </span>
          )}
          {display.subIssues && issue.sub_issues.total > 0 && (
            <span className={cx(chip, 'bg-zinc-100 text-zinc-600 dark:bg-zinc-700 dark:text-zinc-300')} title="Sub-issues done">
              <GitBranch className="size-3" />
              {issue.sub_issues.done}/{issue.sub_issues.total}
            </span>
          )}
          {display.estimate && issue.estimate != null && (
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-zinc-200 px-1.5 text-[11px] font-semibold text-zinc-700 dark:bg-zinc-600 dark:text-zinc-100" title="Story points">
              {estimateLabel(project?.estimate_scale ?? 'fibonacci', issue.estimate)}
            </span>
          )}
          {display.priority && issue.priority !== 'none' && (
            <span title={`Priority: ${issue.priority}`} className="flex">
              <PriorityIcon priority={issue.priority} className="size-4" />
            </span>
          )}
          {display.assignee && <AvatarStack users={assignees} size={24} />}
        </div>
      </div>
    </div>
  );
}

export type { ProjectDetail };
