import type { ReactNode } from 'react';
import { CalendarDays, Hash, Zap, RefreshCcw, Tag, Users } from 'lucide-react';
import { api, useEpics, useProject, useUsers, type Issue, type IssueFilters, type ProjectDetail } from '../api';
import {
  Avatar,
  AvatarStack,
  ESTIMATE_SCALES,
  LabelChip,
  PRIORITIES,
  PRIORITY_LABEL,
  Popover,
  PriorityIcon,
  SelectMenu,
  StateIcon,
  TypeIcon,
  COLOR_SWATCHES,
  cx,
  epicColor,
  estimateLabel,
  fmtDate,
  toastError,
} from '../ui';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Property pickers shared by the board cards, list rows, spreadsheet cells, issue page and create modal.
 * Each picker renders a compact trigger and a searchable popover; `onChange` receives the new value.
 */

const triggerCls = (variant: 'chip' | 'icon' | 'row') =>
  cx(
    'inline-flex items-center gap-1.5 rounded text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:pointer-events-none',
    variant === 'chip' && 'h-6 border border-zinc-200 px-1.5 text-xs dark:border-zinc-700',
    variant === 'icon' && 'h-6 px-1',
    variant === 'row' && 'min-h-7 w-full px-2 py-1',
  );

type Variant = 'chip' | 'icon' | 'row';

export function StatePicker({ project, value, onChange, variant = 'chip', disabled }: { project: ProjectDetail; value: string; onChange: (id: string) => void; variant?: Variant; disabled?: boolean }) {
  const st = project.states.find((s) => s.id === value);
  return (
    <Popover trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)} title={st?.name}>
        {st && <StateIcon category={st.category} color={st.color} />}
        {variant !== 'icon' && <span className="truncate">{st?.name ?? 'State'}</span>}
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={project.states.map((s) => ({ value: s.id, label: s.name, icon: <StateIcon category={s.category} color={s.color} /> }))}
          value={value}
          onChange={(v) => {
            onChange(v);
            close();
          }}
        />
      )}
    </Popover>
  );
}

export function PriorityPicker({ value, onChange, variant = 'chip', disabled }: { value: Issue['priority']; onChange: (p: Issue['priority']) => void; variant?: Variant; disabled?: boolean }) {
  return (
    <Popover width={200} trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)} title={PRIORITY_LABEL[value]}>
        <PriorityIcon priority={value} />
        {variant !== 'icon' && <span>{PRIORITY_LABEL[value]}</span>}
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))}
          value={value}
          onChange={(v) => {
            onChange(v);
            close();
          }}
        />
      )}
    </Popover>
  );
}

export function AssigneePicker({ value, onChange, variant = 'chip', disabled, project }: { value: string[]; onChange: (ids: string[]) => void; variant?: Variant; disabled?: boolean; project?: ProjectDetail }) {
  const { data: users = [] } = useUsers();
  const members = new Set(project?.members.map((m) => m.id) ?? []);
  const selected = value.map((id) => users.find((u) => u.id === id));
  const candidates = users
    .filter((u) => (value.includes(u.id) || (u.active && !u.is_bot && (u.role !== 'guest' || members.has(u.id)))))
    .sort((a, b) => Number(members.has(b.id)) - Number(members.has(a.id)) || a.name.localeCompare(b.name));
  return (
    <Popover trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)}>
        {value.length ? <AvatarStack users={selected} size={18} /> : <Users className="size-4 text-zinc-400" />}
        {variant === 'row' && <span className="truncate">{value.length ? selected.map((u) => u?.name).join(', ') : 'Unassigned'}</span>}
        {variant === 'chip' && !value.length && <span className="text-zinc-500">Assignee</span>}
      </button>
    )}>
      <SelectMenu multi options={candidates.map((u) => ({ value: u.id, label: u.name, icon: <Avatar user={u} size={18} />, hint: u.is_bot ? 'bot' : undefined }))} value={value} onChange={onChange} placeholder="Assign to…" />
    </Popover>
  );
}

export function LabelPicker({ project, value, onChange, variant = 'chip', disabled, compact }: { project: ProjectDetail; value: string[]; onChange: (ids: string[]) => void; variant?: Variant; disabled?: boolean; /** Show at most this many plain chips plus a "+N" count as the trigger (list rows). */ compact?: number }) {
  const qc = useQueryClient();
  const labels = value.map((id) => project.labels.find((l) => l.id === id)).filter(Boolean) as ProjectDetail['labels'];
  const remove = (id: string) => onChange(value.filter((v) => v !== id));
  return (
    // A div rather than a <button>: each chip carries its own remove button, and buttons must not nest.
    <Popover trigger={({ toggle }) => (
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        onClick={disabled ? undefined : toggle}
        onKeyDown={(e) => {
          if (disabled || (e.key !== 'Enter' && e.key !== ' ')) return;
          e.preventDefault();
          toggle();
        }}
        title={compact !== undefined ? labels.map((l) => l.name).join(', ') : undefined}
        className={compact !== undefined ? cx('inline-flex items-center gap-1 rounded-full', disabled ? 'pointer-events-none' : 'cursor-pointer hover:opacity-80') : cx(triggerCls(variant), 'flex-wrap', disabled ? 'pointer-events-none' : 'cursor-pointer')}
      >
        {compact !== undefined && labels.length ? (
          <>
            {labels.slice(0, compact).map((l) => <LabelChip key={l.id} label={l} />)}
            {labels.length > compact && <span className="shrink-0 text-xs text-zinc-500">+{labels.length - compact}</span>}
          </>
        ) : labels.length ? (
          variant === 'icon' ? (
            <span className="flex items-center gap-1 text-xs"><Tag className="size-3.5" />{labels.length}</span>
          ) : (
            labels.map((l) => <LabelChip key={l.id} label={l} onRemove={disabled ? undefined : () => remove(l.id)} />)
          )
        ) : (
          <>
            <Tag className="size-4 text-zinc-400" />
            {variant !== 'icon' && <span className="text-zinc-500">Labels</span>}
          </>
        )}
      </div>
    )}>
      <SelectMenu
        multi
        options={project.labels.map((l) => ({ value: l.id, label: l.name, icon: <span className="size-2.5 rounded-full" style={{ background: l.color }} /> }))}
        value={value}
        onChange={onChange}
        placeholder="Labels…"
        onCreate={async (name) => {
          try {
            const color = COLOR_SWATCHES[Math.floor(Math.random() * COLOR_SWATCHES.length)];
            const l = await api(`/api/projects/${project.key}/labels`, { body: { name, color } });
            await qc.invalidateQueries({ queryKey: ['project', project.key] });
            onChange([...value, l.id]);
          } catch (e) {
            toastError(e);
          }
        }}
      />
    </Popover>
  );
}

export function EstimatePicker({ project, value, onChange, variant = 'chip', disabled }: { project: ProjectDetail; value: number | null; onChange: (v: number | null) => void; variant?: Variant; disabled?: boolean }) {
  const scale = ESTIMATE_SCALES[project.estimate_scale] ?? ESTIMATE_SCALES.fibonacci;
  return (
    <Popover width={180} trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)} title="Story points">
        <Hash className="size-3.5 text-zinc-400" />
        <span className={cx(value == null && 'text-zinc-500')}>{value == null ? (variant === 'icon' ? '' : 'Story points') : estimateLabel(project.estimate_scale, value)}</span>
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={[{ value: 'none', label: 'No story points' }, ...scale.map((s) => ({ value: String(s.value), label: s.label }))]}
          value={value == null ? 'none' : String(value)}
          onChange={(v: string) => {
            onChange(v === 'none' ? null : Number(v));
            close();
          }}
        />
      )}
    </Popover>
  );
}

export function TypePicker({ project, value, onChange, variant = 'chip', disabled }: { project: ProjectDetail; value: string | null; onChange: (id: string | null) => void; variant?: Variant; disabled?: boolean }) {
  const t = project.types.find((x) => x.id === value);
  return (
    <Popover width={200} trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)} title={t?.name}>
        <TypeIcon type={t} />
        {variant !== 'icon' && <span className={cx(!t && 'text-zinc-500')}>{t?.name ?? 'Type'}</span>}
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={project.types.map((x) => ({ value: x.id, label: x.name, icon: <TypeIcon type={x} /> }))}
          value={value}
          onChange={(v) => {
            onChange(v);
            close();
          }}
        />
      )}
    </Popover>
  );
}

export function CyclePicker({ project, value, onChange, variant = 'chip', disabled }: { project: ProjectDetail; value: string | null; onChange: (id: string | null) => void; variant?: Variant; disabled?: boolean }) {
  const c = project.cycles.find((x) => x.id === value);
  const open = project.cycles.filter((x) => x.status !== 'completed' || x.id === value);
  // Completed sprints come up only when searched for (newest first), so a done issue can still be filed under one.
  const completed = project.cycles.filter((x) => x.status === 'completed' && x.id !== value).sort((a, b) => (b.end_date ?? b.completed_at ?? '').localeCompare(a.end_date ?? a.completed_at ?? ''));
  return (
    <Popover trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)} title={c ? `Sprint ${c.name}` : 'Sprint'}>
        <RefreshCcw className="size-3.5 text-zinc-400" />
        {/* The icon variant (list rows) shows the sprint's name once there is one: a bare icon is the "no sprint" placeholder. */}
        {(variant !== 'icon' || c) && <span className={cx('truncate', variant === 'icon' && 'max-w-28', !c && 'text-zinc-500')}>{c?.name ?? 'Sprint'}</span>}
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={[
            { value: 'none', label: 'No sprint' },
            ...open.map((x) => ({ value: x.id, label: x.name, hint: x.status === 'active' ? 'active' : x.status === 'completed' ? 'completed' : undefined })),
            ...completed.map((x) => ({ value: x.id, label: x.name, hint: 'completed', searchOnly: true })),
          ]}
          placeholder="Search… (also completed sprints)"
          value={value ?? 'none'}
          onChange={(v: string) => {
            onChange(v === 'none' ? null : v);
            close();
          }}
        />
      )}
    </Popover>
  );
}

/**
 * Parent epic: an open issue of one of the project's epic types (that is how Jira-imported epics live).
 * `value` is the parent issue id.
 */
export function EpicPicker({ project, value, onChange, variant = 'chip', disabled, current: known, via }: { project: ProjectDetail; /** `undefined`: nothing is current (a bulk edit), so no entry is ticked. */ value: string | null | undefined; onChange: (id: string | null) => void; variant?: Variant; disabled?: boolean; /** The current epic as the issue knows it, for an epic of another project (not among this project's epics). */ current?: { id: string; key: string; title: string; color?: string | null }; /** The epic is inherited through this parent (its key): shown dimmed with a dashed edge. */ via?: string }) {
  const { data: epics = [] } = useEpics(project.key);
  const current = epics.find((e) => e.id === value) ?? (known && known.id === value ? known : undefined);
  // Every epic can be picked, finished ones too; those sort below the open ones and say so.
  const closed = (e: { state_category: string }) => (e.state_category === 'completed' ? 'done' : e.state_category === 'cancelled' ? 'cancelled' : '');
  const options = [...epics].sort((a, b) => Number(!!closed(a)) - Number(!!closed(b)) || b.number - a.number);
  return (
    <Popover width={320} trigger={({ toggle }) => (
      // With an epic, the chip looks like EpicChip (sprint rows, board cards): tinted in the epic's colour, filled bolt.
      <button disabled={disabled} onClick={toggle} className={cx(triggerCls(variant), current && variant === 'chip' && 'border-transparent dark:border-transparent', current && via && 'border-dashed opacity-70 dark:border-dashed')} title={current ? `Epic: ${current.key} ${current.title}${via ? ` (via ${via})` : ''}` : 'Epic'} style={current && variant !== 'icon' ? (via ? { background: `${epicColor(current)}14`, borderColor: `${epicColor(current)}80` } : { background: `${epicColor(current)}26`, boxShadow: `inset 0 0 0 1px ${epicColor(current)}40` }) : undefined}>
        <Zap className={cx('size-3.5 shrink-0', !current && 'text-zinc-400')} style={current ? { color: epicColor(current) } : undefined} fill={current ? epicColor(current) : 'none'} />
        {variant !== 'icon' && <span className={cx('max-w-48 truncate', !current && 'text-zinc-500')}>{current ? current.title : 'Epic'}</span>}
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={[{ value: 'none', label: 'No epic' }, ...options.map((e) => ({ value: e.id, label: e.title, hint: closed(e) ? `${e.key} · ${closed(e)}` : e.key }))]}
          value={value === undefined ? null : (value ?? 'none')}
          onChange={(v: string) => {
            onChange(v === 'none' ? null : v);
            close();
          }}
          placeholder="Epic…"
        />
      )}
    </Popover>
  );
}

export function DatePicker({ value, onChange, placeholder = 'Date', variant = 'chip', disabled, overdueCheck }: { value: string | null; onChange: (d: string | null) => void; placeholder?: string; variant?: Variant; disabled?: boolean; overdueCheck?: boolean }) {
  const overdue = overdueCheck && value && value < new Date().toISOString().slice(0, 10);
  return (
    <Popover width={220} trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={cx(triggerCls(variant), overdue && 'text-red-600')}>
        <CalendarDays className="size-3.5 text-zinc-400" />
        <span className={cx(!value && 'text-zinc-500')}>{value ? fmtDate(value) : variant === 'icon' ? '' : placeholder}</span>
      </button>
    )}>
      {(close) => (
        <div className="space-y-2 p-2">
          <input type="date" value={value ?? ''} onChange={(e) => { onChange(e.target.value || null); close(); }} className="w-full rounded border border-zinc-200 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900" />
          <div className="flex flex-wrap gap-1">
            {[['Today', 0], ['Tomorrow', 1], ['In a week', 7], ['In 2 weeks', 14]].map(([l, d]) => (
              <button key={l} onClick={() => { onChange(new Date(Date.now() + (d as number) * 86400_000).toISOString().slice(0, 10)); close(); }} className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs dark:bg-zinc-800">
                {l}
              </button>
            ))}
            {value && (
              <button onClick={() => { onChange(null); close(); }} className="rounded px-1.5 py-0.5 text-xs text-red-600">
                Clear
              </button>
            )}
          </div>
        </div>
      )}
    </Popover>
  );
}

/** Row in a properties sidebar: label on the left, picker on the right. */
export function PropRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-center gap-2 py-0.5">
      <span className="text-xs text-zinc-500">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Convenience hook: project metadata by key (states, labels, …) with a stable empty fallback. */
export function useProjectMeta(key?: string) {
  return useProject(key).data;
}

export type { IssueFilters };
