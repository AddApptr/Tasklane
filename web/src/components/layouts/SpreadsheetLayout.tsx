import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useUpdateIssue, type Issue } from '../../api';
import { PRIORITY_ORDER, TypeIcon, cx, fmtDate, toastError } from '../../ui';
import { AssigneePicker, CyclePicker, DatePicker, EpicPicker, EstimatePicker, LabelPicker, PriorityPicker, StatePicker, TypePicker } from '../properties';
import { canEditProject, useIssueProject, type LayoutProps } from './shared';

type Col = { id: string; label: string; width: number; sort?: (a: Issue, b: Issue) => number };
const STATE_ORDER = { backlog: 0, unstarted: 1, started: 2, completed: 3, cancelled: 4 };
const cmpStr = (a: string | null, b: string | null) => (a ?? '￿').localeCompare(b ?? '￿');

const COLS: Col[] = [
  { id: 'epic', label: 'Epic', width: 180, sort: (a, b) => cmpStr(a.parent?.title ?? null, b.parent?.title ?? null) },
  { id: 'state', label: 'State', width: 150, sort: (a, b) => STATE_ORDER[a.state.category] - STATE_ORDER[b.state.category] || a.state.name.localeCompare(b.state.name) },
  { id: 'priority', label: 'Priority', width: 120, sort: (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] },
  { id: 'assignees', label: 'Assignees', width: 170, sort: (a, b) => b.assignee_ids.length - a.assignee_ids.length },
  { id: 'labels', label: 'Labels', width: 200, sort: (a, b) => b.label_ids.length - a.label_ids.length },
  { id: 'type', label: 'Type', width: 120, sort: (a, b) => cmpStr(a.type?.name ?? null, b.type?.name ?? null) },
  { id: 'estimate', label: 'Story points', width: 110, sort: (a, b) => (a.estimate ?? -1) - (b.estimate ?? -1) },
  { id: 'cycle', label: 'Sprint', width: 150, sort: (a, b) => cmpStr(a.cycle_id, b.cycle_id) },
  { id: 'start', label: 'Start date', width: 120, sort: (a, b) => cmpStr(a.start_date, b.start_date) },
  { id: 'due', label: 'Due date', width: 120, sort: (a, b) => cmpStr(a.due_date, b.due_date) },
  { id: 'created', label: 'Created', width: 110, sort: (a, b) => a.created_at.localeCompare(b.created_at) },
  { id: 'updated', label: 'Updated', width: 110, sort: (a, b) => a.updated_at.localeCompare(b.updated_at) },
];

export function SpreadsheetLayout(props: LayoutProps) {
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const rows = useMemo(() => {
    const col = COLS.find((c) => c.id === sort?.col);
    if (!col?.sort || !sort) return props.issues;
    return [...props.issues].sort((a, b) => col.sort!(a, b) * sort.dir);
  }, [props.issues, sort]);
  const headerBtn = (id: string, label: string, sortable: boolean) => (
    <button
      disabled={!sortable}
      onClick={() => setSort((s) => (s?.col === id ? (s.dir === 1 ? { col: id, dir: -1 } : null) : { col: id, dir: 1 }))}
      className="flex items-center gap-1 font-medium"
    >
      {label}
      {sort?.col === id && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
    </button>
  );
  return (
    <div className="h-full overflow-auto scrollbar-thin">
      <table className="min-w-max border-separate border-spacing-0 text-[13px]">
        <thead className="sticky top-0 z-20 bg-zinc-50 text-left text-xs text-zinc-500 dark:bg-zinc-900">
          <tr>
            <th className="sticky left-0 z-10 w-[380px] min-w-[380px] border-b border-r border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
              {headerBtn('key', 'Issue', false)}
            </th>
            {COLS.map((c) => (
              <th key={c.id} style={{ width: c.width, minWidth: c.width }} className="border-b border-r border-zinc-200 px-2 py-2 dark:border-zinc-800">
                {headerBtn(c.id, c.label, !!c.sort)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <SheetRow key={i.id} issue={i} {...props} />
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="py-16 text-center text-sm text-zinc-500">No issues match these filters.</div>}
    </div>
  );
}

function SheetRow({ issue, project: explorerProject, openPeek }: LayoutProps & { issue: Issue }) {
  const project = useIssueProject(issue, explorerProject);
  const update = useUpdateIssue();
  const edit = canEditProject(project) && !issue.archived_at;
  const isSubtask = !!project?.types.find((t) => t.id === issue.type_id)?.is_subtask;
  const patch = (p: Record<string, any>) => update.mutate({ key: issue.key, patch: p }, { onError: toastError });
  const td = 'border-b border-r border-zinc-100 px-1 dark:border-zinc-800/70';
  return (
    <tr className="group/s hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
      <td onClick={() => openPeek(issue.key)} className="sticky left-0 z-10 cursor-pointer border-b border-r border-zinc-100 bg-white px-3 py-1.5 group-hover/s:bg-zinc-50 dark:border-zinc-800/70 dark:bg-zinc-950 dark:group-hover/s:bg-zinc-900">
        <div className="flex items-center gap-2">
          <span className="w-16 shrink-0 text-xs text-zinc-500">{issue.key}</span>
          <TypeIcon type={issue.type} className="size-3.5 shrink-0" />
          <span className="truncate">{issue.title}</span>
        </div>
      </td>
      {project ? (
        <>
          <td className={td}><EpicPicker variant="row" project={project} value={issue.parent_id} onChange={(v) => patch({ parent_id: v })} disabled={!edit || !!issue.type?.is_epic || isSubtask} /></td>
          <td className={td}><StatePicker variant="row" project={project} value={issue.state_id} onChange={(v) => patch({ state_id: v })} disabled={!edit} /></td>
          <td className={td}><PriorityPicker variant="row" value={issue.priority} onChange={(v) => patch({ priority: v })} disabled={!edit} /></td>
          <td className={td}><AssigneePicker variant="row" project={project} value={issue.assignee_ids} onChange={(v) => patch({ assignee_ids: v })} disabled={!edit} /></td>
          <td className={td}><LabelPicker variant="row" project={project} value={issue.label_ids} onChange={(v) => patch({ label_ids: v })} disabled={!edit} /></td>
          <td className={td}><TypePicker variant="row" project={project} value={issue.type_id} onChange={(v) => patch({ type_id: v })} disabled={!edit} /></td>
          <td className={td}><EstimatePicker variant="row" project={project} value={issue.estimate} onChange={(v) => patch({ estimate: v })} disabled={!edit} /></td>
          <td className={td}><CyclePicker variant="row" project={project} value={issue.cycle_id} onChange={(v) => patch({ cycle_id: v })} disabled={!edit} /></td>
          <td className={td}><DatePicker variant="row" value={issue.start_date} onChange={(v) => patch({ start_date: v })} disabled={!edit} placeholder="—" /></td>
          <td className={td}><DatePicker variant="row" value={issue.due_date} onChange={(v) => patch({ due_date: v })} disabled={!edit} placeholder="—" overdueCheck /></td>
        </>
      ) : (
        <td colSpan={10} className={cx(td, 'px-2 text-xs text-zinc-400')}>Loading…</td>
      )}
      <td className={cx(td, 'px-2 text-xs text-zinc-500')}>{fmtDate(issue.created_at)}</td>
      <td className={cx(td, 'px-2 text-xs text-zinc-500')}>{fmtDate(issue.updated_at)}</td>
    </tr>
  );
}
