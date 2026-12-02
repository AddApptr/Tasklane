import { useEffect, useMemo, useRef, useState } from 'react';
import { useUpdateIssue, type Issue } from '../../api';
import { Button, StateIcon, cx, fmtDate, toastError } from '../../ui';
import { addDays, canEditProject, diffDays, todayStr, useIssueProject, type LayoutProps } from './shared';

type Scale = 'day' | 'week';
const DAY_W: Record<Scale, number> = { day: 32, week: 10 };
const ROW_H = 36;
const LEFT_W = 300;

type DragState = { issueId: string; mode: 'move' | 'start' | 'end'; originX: number; start: string; end: string; delta: number };

/** Gantt view: bars span start_date → due_date; drag to move, drag the ends to resize. */
export function TimelineLayout(props: LayoutProps) {
  const { issues, openPeek, project } = props;
  const [scale, setScale] = useState<Scale>('day');
  const update = useUpdateIssue();
  const scroller = useRef<HTMLDivElement>(null);
  const [drag, setDragState] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const setDrag = (d: DragState | null) => {
    dragRef.current = d;
    setDragState(d);
  };
  const dayW = DAY_W[scale];

  const dated = issues.filter((i) => i.start_date || i.due_date);
  const undated = issues.filter((i) => !i.start_date && !i.due_date);
  const range = useMemo(() => {
    const today = todayStr();
    let min = addDays(today, -14);
    let max = addDays(today, 60);
    for (const i of dated) {
      const s = i.start_date ?? i.due_date!;
      const e = i.due_date ?? i.start_date!;
      if (s < min) min = addDays(s, -7);
      if (e > max) max = addDays(e, 14);
    }
    // Align to Monday.
    const dow = (new Date(min + 'T00:00:00Z').getUTCDay() + 6) % 7;
    min = addDays(min, -dow);
    return { min, days: diffDays(min, max) + 1 };
  }, [dated]);

  // Scroll so today is in view on first render / scale change.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, diffDays(range.min, todayStr()) * dayW - 200);
  }, [scale, range.min, dayW]);

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (d) setDrag({ ...d, delta: Math.round((e.clientX - d.originX) / dayW) });
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      const issue = d && issues.find((i) => i.id === d.issueId);
      if (!d || !issue) return;
      // A press without movement is a click: open the issue.
      if (!d.delta) return openPeek(issue.key);
      const { start, end } = applied(d);
      update.mutate({ key: issue.key, patch: { start_date: start, due_date: end } }, { onError: toastError });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [drag?.issueId, dayW]); // eslint-disable-line react-hooks/exhaustive-deps

  const weeks = useMemo(() => {
    const out: { date: string; offset: number }[] = [];
    for (let d = 0; d < range.days; d += 7) out.push({ date: addDays(range.min, d), offset: d });
    return out;
  }, [range]);
  const todayOffset = diffDays(range.min, todayStr());
  const width = range.days * dayW;

  const rows = [...dated, ...undated];
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-4 py-2 text-xs text-zinc-500">
        <span>Drag bars to reschedule; drag their edges to change start or due date. Click an empty row to schedule an undated issue.</span>
        <div className="ml-auto flex gap-1">
          {(['day', 'week'] as Scale[]).map((s) => (
            <Button key={s} size="sm" variant={scale === s ? 'primary' : 'secondary'} onClick={() => setScale(s)}>
              {s === 'day' ? 'Days' : 'Weeks'}
            </Button>
          ))}
        </div>
      </div>
      <div ref={scroller} className="relative flex-1 overflow-auto border-t border-zinc-200 scrollbar-thin dark:border-zinc-800">
        <div style={{ width: LEFT_W + width }} className="relative">
          {/* Header */}
          <div className="sticky top-0 z-20 flex h-9 border-b border-zinc-200 bg-zinc-50 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="sticky left-0 z-10 flex shrink-0 items-center border-r border-zinc-200 bg-zinc-50 px-3 font-medium dark:border-zinc-800 dark:bg-zinc-900" style={{ width: LEFT_W }}>
              Issue
            </div>
            <div className="relative" style={{ width }}>
              {weeks.map((w) => (
                <div key={w.date} className="absolute top-0 h-full border-l border-zinc-200 px-1 pt-2 dark:border-zinc-800" style={{ left: w.offset * dayW, width: 7 * dayW }}>
                  {fmtDate(w.date)}
                </div>
              ))}
            </div>
          </div>
          {/* Grid lines + today */}
          <div className="pointer-events-none absolute bottom-0 top-9" style={{ left: LEFT_W, width }}>
            {weeks.map((w) => (
              <div key={w.date} className="absolute inset-y-0 border-l border-zinc-100 dark:border-zinc-800/60" style={{ left: w.offset * dayW }} />
            ))}
            {todayOffset >= 0 && todayOffset < range.days && <div className="absolute inset-y-0 z-10 w-px bg-red-500" style={{ left: todayOffset * dayW + dayW / 2 }} />}
          </div>
          {rows.map((i, idx) => (
            <TimelineRow
              key={i.id}
              issue={i}
              {...props}
              rangeMin={range.min}
              dayW={dayW}
              drag={drag?.issueId === i.id ? drag : null}
              onDragStart={(mode, x) => setDrag({ issueId: i.id, mode, originX: x, start: i.start_date ?? i.due_date!, end: i.due_date ?? i.start_date!, delta: 0 })}
              onSchedule={(day) => update.mutate({ key: i.key, patch: { start_date: day, due_date: addDays(day, 4) } }, { onError: toastError })}
              firstUndated={idx === dated.length}
              openPeek={openPeek}
              project={project}
            />
          ))}
          {!rows.length && <div className="py-16 text-center text-sm text-zinc-500">No issues match these filters.</div>}
        </div>
      </div>
    </div>
  );
}

function applied(d: DragState) {
  let start = d.start;
  let end = d.end;
  if (d.mode === 'move') {
    start = addDays(start, d.delta);
    end = addDays(end, d.delta);
  } else if (d.mode === 'start') start = addDays(start, d.delta) > end ? end : addDays(start, d.delta);
  else end = addDays(end, d.delta) < start ? start : addDays(end, d.delta);
  return { start, end };
}

function TimelineRow({ issue, project: explorerProject, rangeMin, dayW, drag, onDragStart, onSchedule, firstUndated, openPeek }: LayoutProps & { issue: Issue; rangeMin: string; dayW: number; drag: DragState | null; onDragStart: (mode: DragState['mode'], x: number) => void; onSchedule: (day: string) => void; firstUndated: boolean }) {
  const project = useIssueProject(issue, explorerProject);
  const edit = canEditProject(project);
  const hasDates = !!(issue.start_date || issue.due_date);
  const base = { start: issue.start_date ?? issue.due_date!, end: issue.due_date ?? issue.start_date! };
  const { start, end } = drag ? applied(drag) : base;
  const left = hasDates ? diffDays(rangeMin, start) * dayW : 0;
  const w = hasDates ? (diffDays(start, end) + 1) * dayW : 0;
  const color = issue.state.color;
  const handle = (mode: DragState['mode']) => (e: React.PointerEvent) => {
    if (!edit) return;
    e.stopPropagation();
    e.preventDefault();
    onDragStart(mode, e.clientX);
  };
  return (
    <>
      {firstUndated && (
        <div className="sticky left-0 flex h-8 items-center bg-zinc-50 px-3 text-xs font-medium text-zinc-500 dark:bg-zinc-900" style={{ width: LEFT_W }}>
          No dates — click a day on the row to schedule
        </div>
      )}
      <div className="group/t relative flex border-b border-zinc-100 dark:border-zinc-800/60" style={{ height: ROW_H }}>
        <div onClick={() => openPeek(issue.key)} className="sticky left-0 z-10 flex shrink-0 cursor-pointer items-center gap-2 border-r border-zinc-200 bg-white px-3 text-[13px] hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900" style={{ width: LEFT_W }}>
          <StateIcon category={issue.state.category} color={issue.state.color} className="size-3.5 shrink-0" />
          <span className="w-16 shrink-0 text-xs text-zinc-500">{issue.key}</span>
          <span className="truncate">{issue.title}</span>
        </div>
        <div
          className={cx('relative flex-1', !hasDates && edit && 'cursor-copy hover:bg-brand-50/40 dark:hover:bg-brand-600/5')}
          onClick={(e) => {
            if (hasDates || !edit) return;
            const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            onSchedule(addDays(rangeMin, Math.floor((e.clientX - rect.left) / dayW)));
          }}
        >
          {hasDates && (
            <div
              onPointerDown={handle('move')}
              onClick={() => !edit && openPeek(issue.key)}
              title={`${fmtDate(start)} → ${fmtDate(end)}`}
              className={cx('absolute top-1.5 flex h-6 items-center overflow-hidden rounded-md px-2 text-xs font-medium text-white shadow-sm', edit && 'cursor-grab active:cursor-grabbing', drag && 'ring-2 ring-brand-500')}
              style={{ left, width: Math.max(w, dayW), background: color }}
            >
              {edit && <span onPointerDown={handle('start')} className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-black/20" />}
              <span className="truncate">{issue.title}</span>
              {edit && <span onPointerDown={handle('end')} className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-black/20" />}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
