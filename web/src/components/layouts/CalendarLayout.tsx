import { useEffect, useMemo, useState } from 'react';
import { DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useUpdateIssue, type Issue } from '../../api';
import { Button, PriorityIcon, StateIcon, cx, toastError } from '../../ui';
import { openCreateIssue } from '../CreateIssueModal';
import { addDays, canEditProject, todayStr, type LayoutProps } from './shared';

/** Monday-first month grid covering `month` (YYYY-MM). */
function monthGrid(month: string) {
  const first = month + '-01';
  const dow = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const start = addDays(first, -dow);
  const days: string[] = [];
  for (let i = 0; i < 42; i++) days.push(addDays(start, i));
  // Drop a trailing week that's entirely in the next month.
  return days.slice(35, 42).every((d) => d.slice(0, 7) !== month) ? days.slice(0, 35) : days;
}

export function CalendarLayout(props: LayoutProps & { onRangeChange: (from: string, to: string) => void }) {
  const { issues, project, projectKey, createDefaults, onRangeChange } = props;
  const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const days = useMemo(() => monthGrid(month), [month]);
  const update = useUpdateIssue();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const [dragging, setDragging] = useState<Issue | null>(null);
  const editable = canEditProject(project) || !projectKey;

  useEffect(() => onRangeChange(days[0], days[days.length - 1]), [days, onRangeChange]);

  const byDay = useMemo(() => {
    const m = new Map<string, Issue[]>();
    for (const i of issues) {
      const d = i.due_date ?? i.start_date;
      if (d) m.set(d, [...(m.get(d) ?? []), i]);
    }
    return m;
  }, [issues]);

  const shift = (n: number) => {
    const [y, mo] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, mo - 1 + n, 1));
    setMonth(d.toISOString().slice(0, 7));
  };

  const onEnd = (e: DragEndEvent) => {
    setDragging(null);
    const issue = issues.find((i) => i.id === e.active.id);
    const day = e.over?.id ? String(e.over.id) : null;
    if (!issue || !day) return;
    const patch = issue.due_date || !issue.start_date ? { due_date: day } : { start_date: day };
    if ((issue.due_date ?? issue.start_date) !== day) update.mutate({ key: issue.key, patch }, { onError: toastError });
  };

  const label = new Date(month + '-01T00:00:00Z').toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const today = todayStr();
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-4 py-2">
        <div className="text-base font-semibold">{label}</div>
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => shift(-1)}><ChevronLeft className="size-4" /></Button>
          <Button size="sm" onClick={() => setMonth(todayStr().slice(0, 7))}>Today</Button>
          <Button size="sm" variant="ghost" onClick={() => shift(1)}><ChevronRight className="size-4" /></Button>
        </div>
      </div>
      <div className="grid grid-cols-7 border-y border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="px-2 py-1.5">{d}</div>
        ))}
      </div>
      <DndContext sensors={sensors} onDragStart={(e) => setDragging(issues.find((i) => i.id === e.active.id) ?? null)} onDragEnd={onEnd} onDragCancel={() => setDragging(null)}>
        <div className="grid flex-1 auto-rows-fr grid-cols-7 overflow-y-auto">
          {days.map((d) => (
            <Day key={d} day={d} inMonth={d.slice(0, 7) === month} isToday={d === today} issues={byDay.get(d) ?? []} openPeek={props.openPeek} editable={editable} onAdd={projectKey && canEditProject(project) ? () => openCreateIssue({ projectKey, ...createDefaults, due_date: d }) : undefined} />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>{dragging && <Chip issue={dragging} />}</DragOverlay>
      </DndContext>
    </div>
  );
}

function Day({ day, inMonth, isToday, issues, openPeek, editable, onAdd }: { day: string; inMonth: boolean; isToday: boolean; issues: Issue[]; openPeek: (k: string) => void; editable: boolean; onAdd?: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: day, disabled: !editable });
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? issues : issues.slice(0, 4);
  return (
    <div ref={setNodeRef} className={cx('group/d min-h-28 border-b border-r border-zinc-100 p-1 dark:border-zinc-800', !inMonth && 'bg-zinc-50/60 dark:bg-zinc-900/40', isOver && 'bg-brand-50 dark:bg-brand-600/10')}>
      <div className="mb-1 flex items-center">
        <span className={cx('flex size-6 items-center justify-center rounded-full text-xs', isToday ? 'bg-brand-600 font-semibold text-white' : inMonth ? 'text-zinc-700 dark:text-zinc-300' : 'text-zinc-400')}>{Number(day.slice(8))}</span>
        {onAdd && (
          <button onClick={onAdd} className="ml-auto rounded p-0.5 text-zinc-400 opacity-0 hover:bg-zinc-200 group-hover/d:opacity-100 dark:hover:bg-zinc-800">
            <Plus className="size-3.5" />
          </button>
        )}
      </div>
      <div className="space-y-1">
        {shown.map((i) => (
          <DraggableChip key={i.id} issue={i} onClick={() => openPeek(i.key)} disabled={!editable} />
        ))}
        {issues.length > 4 && (
          <button onClick={() => setShowAll(!showAll)} className="px-1 text-xs text-zinc-500 hover:underline">
            {showAll ? 'Show less' : `+${issues.length - 4} more`}
          </button>
        )}
      </div>
    </div>
  );
}

function DraggableChip({ issue, onClick, disabled }: { issue: Issue; onClick: () => void; disabled: boolean }) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({ id: issue.id, disabled });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} onClick={onClick} className={cx(isDragging && 'opacity-30')}>
      <Chip issue={issue} />
    </div>
  );
}

function Chip({ issue }: { issue: Issue }) {
  return (
    <div className="flex cursor-pointer items-center gap-1 truncate rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-xs shadow-sm hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900">
      <StateIcon category={issue.state.category} color={issue.state.color} className="size-3 shrink-0" />
      <PriorityIcon priority={issue.priority} className="size-3 shrink-0" />
      <span className="text-zinc-500">{issue.key}</span>
      <span className="truncate">{issue.title}</span>
    </div>
  );
}
