import type { ReactNode } from 'react';
import { CalendarDays, Hash, Layers3, RefreshCcw, Tag, Users } from 'lucide-react';
import { api, useModules, useProject, useUsers, type Issue, type IssueFilters, type ProjectDetail } from '../api';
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
    .filter((u) => (u.active || value.includes(u.id)) && (u.role !== 'guest' || members.has(u.id)))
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

export function LabelPicker({ project, value, onChange, variant = 'chip', disabled }: { project: ProjectDetail; value: string[]; onChange: (ids: string[]) => void; variant?: Variant; disabled?: boolean }) {
  const qc = useQueryClient();
  const labels = value.map((id) => project.labels.find((l) => l.id === id)).filter(Boolean) as ProjectDetail['labels'];
  return (
    <Popover trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={cx(triggerCls(variant), 'flex-wrap')}>
        {labels.length ? (
          variant === 'icon' ? (
            <span className="flex items-center gap-1 text-xs"><Tag className="size-3.5" />{labels.length}</span>
          ) : (
            labels.map((l) => <LabelChip key={l.id} label={l} />)
          )
        ) : (
          <>
            <Tag className="size-4 text-zinc-400" />
            {variant !== 'icon' && <span className="text-zinc-500">Labels</span>}
          </>
        )}
      </button>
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
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)} title="Estimate">
        <Hash className="size-3.5 text-zinc-400" />
        <span className={cx(value == null && 'text-zinc-500')}>{value == null ? (variant === 'icon' ? '' : 'Estimate') : estimateLabel(project.estimate_scale, value)}</span>
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={[{ value: 'none', label: 'No estimate' }, ...scale.map((s) => ({ value: String(s.value), label: s.label }))]}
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
  return (
    <Popover trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)}>
        <RefreshCcw className="size-3.5 text-zinc-400" />
        {variant !== 'icon' && <span className={cx('truncate', !c && 'text-zinc-500')}>{c?.name ?? 'Sprint'}</span>}
      </button>
    )}>
      {(close) => (
        <SelectMenu
          options={[{ value: 'none', label: 'No sprint' }, ...open.map((x) => ({ value: x.id, label: x.name, hint: x.status === 'active' ? 'active' : undefined }))]}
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

export function ModulePicker({ project, value, onChange, variant = 'chip', disabled }: { project: ProjectDetail; value: string[]; onChange: (ids: string[]) => void; variant?: Variant; disabled?: boolean }) {
  const { data: modules = [] } = useModules(project.key);
  const names = value.map((id) => modules.find((m) => m.id === id)?.name).filter(Boolean);
  return (
    <Popover trigger={({ toggle }) => (
      <button disabled={disabled} onClick={toggle} className={triggerCls(variant)}>
        <Layers3 className="size-3.5 text-zinc-400" />
        {variant !== 'icon' && <span className={cx('truncate', !names.length && 'text-zinc-500')}>{names.length ? names.join(', ') : 'Epics'}</span>}
      </button>
    )}>
      <SelectMenu multi options={modules.map((m) => ({ value: m.id, label: m.name }))} value={value} onChange={onChange} placeholder="Epics…" />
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
