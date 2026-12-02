import { useState } from 'react';
import { ExternalLink, Zap, Plus } from 'lucide-react';
import { useEpicsOf, type Epic, type IssueFilters } from '../../api';
import { ProgressBar, StateIcon, cx, epicColor } from '../../ui';

const closed = (e: Epic) => e.state_category === 'completed' || e.state_category === 'cancelled';

const card = 'group/epic relative flex h-[46px] shrink-0 flex-col justify-center rounded-md border px-2.5 text-left text-xs transition-colors';
const idle = 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-zinc-600';
const picked = 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-600/15 dark:text-brand-100';

/**
 * The epics overview in small, above the issues: one card per epic. Clicking cards narrows the issues to those
 * epics (several can be on at once; it is the same `epic` filter the Filters menu sets), "All issues" clears them.
 */
export function EpicStrip({ projectKeys, filters, onChange, onOpen, onCreate }: { projectKeys: string[]; filters: IssueFilters; onChange: (f: IssueFilters) => void; onOpen: (key: string) => void; onCreate?: () => void }) {
  const epics = useEpicsOf(projectKeys);
  const [showDone, setShowDone] = useState(false);
  const sel = filters.epic ?? [];
  const toggle = (id: string) => onChange({ ...filters, epic: sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id] });
  const doneCount = epics.filter((e) => closed(e) && !sel.includes(e.id)).length;
  // A done epic that is selected stays visible, so it can be switched off again.
  const shown = epics.filter((e) => showDone || !closed(e) || sel.includes(e.id));
  return (
    <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-zinc-100 px-4 py-2 scrollbar-thin dark:border-zinc-800" role="group" aria-label="Epics">
      <span className="flex shrink-0 items-center gap-1 pr-1 text-xs font-medium text-zinc-500">
        <Zap className="size-3.5" /> Epics
      </span>
      <button type="button" aria-pressed={!sel.length} onClick={() => onChange({ ...filters, epic: undefined })} title="Show the issues of every epic, and those without one" className={cx(card, 'font-medium', sel.length ? idle : picked)}>
        All issues
      </button>
      <button type="button" aria-pressed={sel.includes('none')} onClick={() => toggle('none')} title="Issues that belong to no epic" className={cx(card, 'font-medium', sel.includes('none') ? picked : idle)}>
        No epic
      </button>
      {shown.map((e) => {
        const on = sel.includes(e.id);
        return (
          <div key={e.id} className={cx(card, 'w-48 border-l-[3px] p-0!', on ? picked : idle, closed(e) && !on && 'opacity-70')} style={{ borderLeftColor: epicColor(e) }}>
            <button type="button" aria-pressed={on} onClick={() => toggle(e.id)} title={`${e.key} ${e.title} · ${e.state_name} · ${e.done}/${e.total} done`} className="flex h-full w-full min-w-0 flex-col items-stretch justify-center gap-1 px-2.5 text-left">
              <span className="flex items-center gap-1.5">
                <StateIcon category={e.state_category} color={e.state_color} className="size-3 shrink-0" />
                <span className="truncate font-medium">{e.title}</span>
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                <span className="shrink-0">{e.key}</span>
                <span className="min-w-0 flex-1"><ProgressBar value={e.done} total={e.total} /></span>
                <span className="shrink-0 tabular-nums">{e.done}/{e.total}</span>
              </span>
            </button>
            {/* Epics are not rows of the list any more; this is the way to the epic itself. */}
            <button type="button" onClick={() => onOpen(e.key)} title={`Open ${e.key}`} aria-label={`Open ${e.key}`} className="absolute right-1 top-1 hidden rounded bg-white p-0.5 text-zinc-500 shadow-sm hover:text-zinc-900 group-hover/epic:block dark:bg-zinc-800 dark:hover:text-white">
              <ExternalLink className="size-3" />
            </button>
          </div>
        );
      })}
      {!epics.length && <span className="shrink-0 px-1 text-xs text-zinc-400">No epics yet</span>}
      {(doneCount > 0 || showDone) && (
        <button type="button" onClick={() => setShowDone(!showDone)} className={cx(card, 'text-zinc-500', idle)}>
          {showDone ? 'Hide done' : `+ ${doneCount} done`}
        </button>
      )}
      {onCreate && (
        <button type="button" onClick={onCreate} className={cx(card, 'flex-row! items-center gap-1 border-dashed font-medium text-zinc-600 dark:text-zinc-300', idle)}>
          <Plus className="size-3.5" /> Create epic
        </button>
      )}
    </div>
  );
}
