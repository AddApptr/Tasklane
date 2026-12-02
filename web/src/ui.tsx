import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bookmark,
  Bug,
  Check,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleDot,
  Layers,
  Minus,
  SignalHigh,
  SignalLow,
  SignalMedium,
  SquareCheck,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { Issue, IssueType, Label, Priority, State, StateCategory, User } from './api';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ---------- Icons ----------
export const PRIORITY_LABEL: Record<Priority, string> = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low', none: 'No priority' };
export const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export function PriorityIcon({ priority, className = 'size-4' }: { priority: Priority; className?: string }) {
  switch (priority) {
    case 'urgent':
      return <AlertTriangle className={cx(className, 'text-red-600')} />;
    case 'high':
      return <SignalHigh className={cx(className, 'text-orange-500')} />;
    case 'medium':
      return <SignalMedium className={cx(className, 'text-amber-500')} />;
    case 'low':
      return <SignalLow className={cx(className, 'text-sky-500')} />;
    default:
      return <Minus className={cx(className, 'text-zinc-400')} />;
  }
}

export function StateIcon({ category, color, className = 'size-4' }: { category: StateCategory; color: string; className?: string }) {
  const style = { color };
  switch (category) {
    case 'backlog':
      return <CircleDashed className={className} style={style} />;
    case 'unstarted':
      return <Circle className={className} style={style} />;
    case 'started':
      return <CircleDot className={className} style={style} />;
    case 'completed':
      return <CheckCircle2 className={className} style={style} />;
    default:
      return <XCircle className={className} style={style} />;
  }
}

export function TypeIcon({ type, className = 'size-4' }: { type: Pick<IssueType, 'icon' | 'color'> | null | undefined; className?: string }) {
  if (!type) return null;
  const style = { color: type.color };
  const I = { bug: Bug, story: Bookmark, epic: Zap, subtask: Layers, task: SquareCheck }[type.icon] ?? SquareCheck;
  return <I className={className} style={style} />;
}

/** Google profile-picture URLs that failed to load this session (expired/revoked) — fall back to initials. */
const brokenAvatars = new Set<string>();

export function Avatar({ user, size = 20 }: { user?: (Pick<User, 'name' | 'color' | 'is_bot'> & { avatar_url?: string | null }) | null; size?: number }) {
  const [, setBroken] = useState(0);
  if (!user) return <span className="inline-block rounded-full border border-dashed border-zinc-300 dark:border-zinc-600" style={{ width: size, height: size }} />;
  const src = user.avatar_url && !user.is_bot && !brokenAvatars.has(user.avatar_url) ? user.avatar_url : null;
  if (src)
    return (
      <img
        src={src}
        alt={user.name}
        title={user.name}
        width={size}
        height={size}
        loading="lazy"
        // googleusercontent.com may reject hotlinked requests that carry a Referer.
        referrerPolicy="no-referrer"
        draggable={false}
        onError={() => {
          brokenAvatars.add(src);
          setBroken((n) => n + 1);
        }}
        className="inline-block shrink-0 select-none rounded-full object-cover"
        style={{ width: size, height: size, background: user.color }}
      />
    );
  const initials = user.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return (
    <span
      title={user.name}
      className="inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, background: user.color, fontSize: Math.max(9, size * 0.42) }}
    >
      {user.is_bot ? '✳' : initials}
    </span>
  );
}

export function AvatarStack({ users, size = 20, max = 3 }: { users: (User | undefined)[]; size?: number; max?: number }) {
  const shown = users.filter(Boolean).slice(0, max) as User[];
  if (!shown.length) return <Avatar user={null} size={size} />;
  return (
    <span className="flex -space-x-1.5">
      {shown.map((u) => (
        <span key={u.id} className="rounded-full ring-2 ring-white dark:ring-zinc-950">
          <Avatar user={u} size={size} />
        </span>
      ))}
      {users.length > max && <span className="pl-2 text-xs text-zinc-500">+{users.length - max}</span>}
    </span>
  );
}

export function LabelChip({ label, onRemove }: { label: Pick<Label, 'name' | 'color'>; onRemove?: () => void }) {
  return (
    <span className="inline-flex max-w-[180px] items-center gap-1 rounded-full border border-zinc-200 px-2 py-0.5 text-xs dark:border-zinc-700">
      <span className="size-2 shrink-0 rounded-full" style={{ background: label.color }} />
      <span className="truncate">{label.name}</span>
      {onRemove && (
        <button onClick={onRemove} className="text-zinc-400 hover:text-zinc-700">
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

// ---------- Buttons & inputs ----------
type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export function Button({ variant = 'secondary', size = 'md', className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'md' }) {
  return (
    <button
      {...props}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-7 px-2 text-xs' : 'h-8 px-3 text-sm',
        variant === 'primary' && 'bg-brand-600 text-white hover:bg-brand-700',
        variant === 'secondary' && 'border border-zinc-200 bg-white hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800',
        variant === 'ghost' && 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800',
        variant === 'danger' && 'bg-red-600 text-white hover:bg-red-700',
        className,
      )}
    />
  );
}

export const inputCls =
  'w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-sm outline-none placeholder:text-zinc-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 dark:border-zinc-700 dark:bg-zinc-900';

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx(inputCls, props.className)} />;
}
export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cx(inputCls, 'min-h-24 font-mono text-[13px]', props.className)} />;
}
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">{label}</span>
      {children}
      {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
    </label>
  );
}
export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx('relative h-5 w-9 rounded-full transition', checked ? 'bg-brand-600' : 'bg-zinc-300 dark:bg-zinc-700')}
      >
        <span className={cx('absolute top-0.5 size-4 rounded-full bg-white shadow transition', checked ? 'left-4.5' : 'left-0.5')} />
      </button>
      {label}
    </label>
  );
}

// ---------- Popover / dropdown ----------
/** Anchored floating panel rendered in a portal; closes on outside click and Escape. */
export function Popover({ trigger, children, align = 'start', width = 240, open: controlled, onOpenChange }: { trigger: (p: { open: boolean; toggle: () => void }) => ReactNode; children: ReactNode | ((close: () => void) => ReactNode); align?: 'start' | 'end'; width?: number; open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlled ?? uncontrolled;
  const setOpen = (o: boolean) => (onOpenChange ? onOpenChange(o) : setUncontrolled(o));
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const r = anchor.current.getBoundingClientRect();
    const left = align === 'end' ? r.right - width : r.left;
    const ph = panel.current?.offsetHeight ?? 300;
    const top = r.bottom + 4 + ph > window.innerHeight ? Math.max(8, r.top - 4 - ph) : r.bottom + 4;
    setPos({ top, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)) });
  }, [open, align, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (panel.current?.contains(e.target as Node) || anchor.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  });

  const close = () => setOpen(false);
  return (
    <>
      <span ref={anchor} className="inline-flex" onClick={(e) => e.stopPropagation()}>
        {trigger({ open, toggle: () => setOpen(!open) })}
      </span>
      {open &&
        createPortal(
          <div
            ref={panel}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width }}
          >
            {typeof children === 'function' ? children(close) : children}
          </div>,
          document.body,
        )}
    </>
  );
}

export interface Option<T extends string = string> {
  value: T;
  label: string;
  icon?: ReactNode;
  hint?: string;
}

/** Searchable single/multi select used for every issue property. */
export function SelectMenu<T extends string>({ options, value, onChange, multi, placeholder = 'Search…', onCreate }: { options: Option<T>[]; value: T | T[] | null; onChange: (v: any) => void; multi?: boolean; placeholder?: string; onCreate?: (name: string) => void }) {
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const filtered = useMemo(() => options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())), [options, q]);
  const selected = new Set(Array.isArray(value) ? value : value ? [value] : []);
  const pick = (o: Option<T>) => {
    if (multi) {
      const next = new Set(selected);
      next.has(o.value) ? next.delete(o.value) : next.add(o.value);
      onChange([...next]);
    } else onChange(o.value);
  };
  return (
    <div>
      <input
        autoFocus
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setHi(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setHi((h) => Math.min(h + 1, filtered.length - 1));
          else if (e.key === 'ArrowUp') setHi((h) => Math.max(h - 1, 0));
          else if (e.key === 'Enter') {
            e.preventDefault();
            if (filtered[hi]) pick(filtered[hi]);
            else if (onCreate && q.trim()) {
              onCreate(q.trim());
              setQ('');
            }
          }
        }}
        placeholder={placeholder}
        className="mb-1 w-full rounded-md bg-zinc-100 px-2 py-1.5 text-sm outline-none dark:bg-zinc-800"
      />
      <div className="max-h-64 overflow-y-auto scrollbar-thin">
        {filtered.map((o, i) => (
          <button
            key={o.value}
            onMouseEnter={() => setHi(i)}
            onClick={() => pick(o)}
            className={cx('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm', i === hi && 'bg-zinc-100 dark:bg-zinc-800')}
          >
            {o.icon}
            <span className="flex-1 truncate">{o.label}</span>
            {o.hint && <span className="text-xs text-zinc-400">{o.hint}</span>}
            {selected.has(o.value) && <Check className="size-3.5 text-brand-600" />}
          </button>
        ))}
        {!filtered.length && !onCreate && <div className="px-2 py-3 text-center text-xs text-zinc-500">No matches</div>}
        {onCreate && q.trim() && !options.some((o) => o.label.toLowerCase() === q.trim().toLowerCase()) && (
          <button onClick={() => { onCreate(q.trim()); setQ(''); }} className="w-full rounded px-2 py-1.5 text-left text-sm text-brand-600 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            + Create “{q.trim()}”
          </button>
        )}
      </div>
    </div>
  );
}

export function MenuItem({ icon, children, onClick, danger, shortcut }: { icon?: ReactNode; children: ReactNode; onClick?: () => void; danger?: boolean; shortcut?: string }) {
  return (
    <button onClick={onClick} className={cx('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800', danger && 'text-red-600')}>
      {icon}
      <span className="flex-1">{children}</span>
      {shortcut && <kbd className="text-xs text-zinc-400">{shortcut}</kbd>}
    </button>
  );
}

// ---------- Modal ----------
export function Modal({ open, onClose, children, width = 640, title }: { open: boolean; onClose: () => void; children: ReactNode; width?: number; title?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 p-4 pt-[10vh] backdrop-blur-[1px]" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="max-h-[80vh] w-full overflow-y-auto rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900" style={{ maxWidth: width }}>
        {title && (
          <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <div className="font-medium">{title}</div>
            <button onClick={onClose} className="text-zinc-400 hover:text-zinc-700">
              <X className="size-4" />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ---------- Toasts ----------
type Toast = { id: number; text: string; kind: 'info' | 'error' };
let pushToast: (t: Omit<Toast, 'id'>) => void = () => {};
export const toast = (text: string) => pushToast({ text, kind: 'info' });
export const toastError = (e: unknown) => pushToast({ text: e instanceof Error ? e.message : String(e), kind: 'error' });
export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    let n = 0;
    pushToast = (t) => {
      const id = ++n;
      setItems((x) => [...x, { ...t, id }]);
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4500);
    };
  }, []);
  return createPortal(
    <div className="fixed bottom-4 right-4 z-[60] space-y-2">
      {items.map((t) => (
        <div key={t.id} className={cx('max-w-sm rounded-lg px-3 py-2 text-sm shadow-lg', t.kind === 'error' ? 'bg-red-600 text-white' : 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900')}>
          {t.text}
        </div>
      ))}
    </div>,
    document.body,
  );
}

// ---------- Markdown ----------
marked.setOptions({ gfm: true, breaks: true });
/** Render markdown safely; issue keys like CORE-12 become links. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => {
    const linked = text.replace(/(^|[\s(])([A-Z][A-Z0-9]{1,9}-\d+)\b/g, '$1[$2](/issue/$2)');
    return DOMPurify.sanitize(marked.parse(linked, { async: false }) as string, { ADD_ATTR: ['target'] });
  }, [text]);
  return <div className={cx('prose-tl', className)} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Markdown editor with write/preview tabs; ⌘/Ctrl+Enter submits. */
export function MarkdownEditor({ value, onChange, onSubmit, placeholder, minRows = 6, autoFocus }: { value: string; onChange: (v: string) => void; onSubmit?: () => void; placeholder?: string; minRows?: number; autoFocus?: boolean }) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  return (
    <div className="rounded-md border border-zinc-200 dark:border-zinc-700">
      <div className="flex gap-1 border-b border-zinc-100 px-1.5 pt-1 text-xs dark:border-zinc-800">
        {(['write', 'preview'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={cx('rounded-t px-2 py-1 capitalize', tab === t ? 'bg-zinc-100 font-medium dark:bg-zinc-800' : 'text-zinc-500')}>
            {t}
          </button>
        ))}
        <span className="ml-auto self-center pr-1 text-zinc-400">Markdown supported</span>
      </div>
      {tab === 'write' ? (
        <textarea
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onSubmit) {
              e.preventDefault();
              onSubmit();
            }
          }}
          rows={minRows}
          placeholder={placeholder}
          className="block w-full resize-y bg-transparent px-3 py-2 font-mono text-[13px] outline-none"
        />
      ) : (
        <div className="min-h-24 px-3 py-2">{value.trim() ? <Markdown text={value} /> : <span className="text-zinc-400">Nothing to preview</span>}</div>
      )}
    </div>
  );
}

// ---------- Misc ----------
export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
      {icon && <div className="text-zinc-300 dark:text-zinc-700">{icon}</div>}
      <div className="font-medium">{title}</div>
      {children && <div className="max-w-md text-sm text-zinc-500">{children}</div>}
    </div>
  );
}

export function Spinner({ className = 'size-4' }: { className?: string }) {
  return <span className={cx('inline-block animate-spin rounded-full border-2 border-zinc-300 border-t-brand-600', className)} />;
}

export function ProgressBar({ value, total, className }: { value: number; total: number; className?: string }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className={cx('h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800', className)}>
      <div className="h-full rounded-full bg-green-500" style={{ width: `${pct}%` }} />
    </div>
  );
}

export const fmtDate = (d: string | null | undefined) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(d).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined }) : '');
export function timeAgo(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return fmtDate(iso);
}

export const PRIORITY_ORDER: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
export const ESTIMATE_SCALES: Record<string, { value: number; label: string }[]> = {
  fibonacci: [1, 2, 3, 5, 8, 13, 21].map((v) => ({ value: v, label: String(v) })),
  linear: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => ({ value: v, label: String(v) })),
  tshirt: [
    { value: 1, label: 'XS' },
    { value: 2, label: 'S' },
    { value: 3, label: 'M' },
    { value: 5, label: 'L' },
    { value: 8, label: 'XL' },
  ],
  hours: [1, 2, 4, 8, 16, 24, 40].map((v) => ({ value: v, label: `${v}h` })),
};
export const estimateLabel = (scale: string, v: number | null) => (v == null ? '' : (ESTIMATE_SCALES[scale]?.find((e) => e.value === v)?.label ?? String(v)));

export const COLOR_SWATCHES = ['#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7', '#d946ef', '#ec4899', '#64748b'];
/** Tailwind-ish palette: each hue at 400/500/600/700, plus neutrals. */
const PALETTE: { name: string; shades: string[] }[] = [
  { name: 'Red', shades: ['#f87171', '#ef4444', '#dc2626', '#b91c1c'] },
  { name: 'Orange', shades: ['#fb923c', '#f97316', '#ea580c', '#c2410c'] },
  { name: 'Amber', shades: ['#fbbf24', '#f59e0b', '#d97706', '#b45309'] },
  { name: 'Lime', shades: ['#a3e635', '#84cc16', '#65a30d', '#4d7c0f'] },
  { name: 'Green', shades: ['#4ade80', '#22c55e', '#16a34a', '#15803d'] },
  { name: 'Teal', shades: ['#2dd4bf', '#14b8a6', '#0d9488', '#0f766e'] },
  { name: 'Cyan', shades: ['#22d3ee', '#06b6d4', '#0891b2', '#0e7490'] },
  { name: 'Sky', shades: ['#38bdf8', '#0ea5e9', '#0284c7', '#0369a1'] },
  { name: 'Blue', shades: ['#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8'] },
  { name: 'Indigo', shades: ['#818cf8', '#6366f1', '#4f46e5', '#4338ca'] },
  { name: 'Violet', shades: ['#a78bfa', '#8b5cf6', '#7c3aed', '#6d28d9'] },
  { name: 'Purple', shades: ['#c084fc', '#a855f7', '#9333ea', '#7e22ce'] },
  { name: 'Fuchsia', shades: ['#e879f9', '#d946ef', '#c026d3', '#a21caf'] },
  { name: 'Pink', shades: ['#f472b6', '#ec4899', '#db2777', '#be185d'] },
  { name: 'Slate', shades: ['#94a3b8', '#64748b', '#475569', '#334155'] },
  { name: 'Stone', shades: ['#a8a29e', '#78716c', '#57534e', '#44403c'] },
];
const RECENT_KEY = 'tl-recent-colors';
const readRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]').filter((c: unknown) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c));
  } catch {
    return [];
  }
};
const pushRecent = (c: string) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([c, ...readRecent().filter((x) => x.toLowerCase() !== c.toLowerCase())].slice(0, 10)));
  } catch {}
};
/** Readable text colour (black/white) on a hex background. */
export const contrastText = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#18181b' : '#ffffff';
};

export function ColorPicker({ value, onChange, showValue }: { value: string; onChange: (c: string) => void; showValue?: boolean }) {
  const [hex, setHex] = useState(value);
  const [recent, setRecent] = useState<string[]>([]);
  const native = useRef<HTMLInputElement>(null);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const pick = (c: string, close?: () => void) => {
    const v = c.toLowerCase();
    onChange(v);
    pushRecent(v);
    setHex(v);
    close?.();
  };
  const Swatch = ({ c, close, size = "size-6" }: { c: string; close: () => void; size?: string }) => (
    <button
      type="button"
      title={c}
      onClick={() => pick(c, close)}
      className={cx(size, 'flex items-center justify-center rounded-md transition hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500', same(c, value) && 'ring-2 ring-zinc-900 ring-offset-1 dark:ring-white dark:ring-offset-zinc-900')}
      style={{ background: c }}
    >
      {same(c, value) && <Check className="size-3" style={{ color: contrastText(c) }} strokeWidth={3} />}
    </button>
  );
  return (
    <Popover
      width={300}
      trigger={({ toggle }) => (
        <button
          type="button"
          onClick={() => {
            setHex(value);
            setRecent(readRecent());
            toggle();
          }}
          className={cx('inline-flex items-center gap-1.5 rounded-md', showValue && 'h-8 border border-zinc-200 pl-1 pr-2 text-xs font-mono text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800')}
          title="Pick a colour"
        >
          <span className="size-6 rounded-md border border-black/10 shadow-inner dark:border-white/10" style={{ background: value }} />
          {showValue && value}
        </button>
      )}
    >
      {(close) => (
        <div className="space-y-2.5 p-2">
          <div className="grid grid-flow-col grid-rows-4 gap-1" style={{ gridTemplateColumns: `repeat(${PALETTE.length / 2}, minmax(0, 1fr))` }}>
            {PALETTE.slice(0, PALETTE.length / 2).flatMap((h) => h.shades.map((c) => <Swatch key={c} c={c} close={close} size="h-6 w-full" />))}
          </div>
          <div className="grid grid-flow-col grid-rows-4 gap-1" style={{ gridTemplateColumns: `repeat(${PALETTE.length / 2}, minmax(0, 1fr))` }}>
            {PALETTE.slice(PALETTE.length / 2).flatMap((h) => h.shades.map((c) => <Swatch key={c} c={c} close={close} size="h-6 w-full" />))}
          </div>
          {recent.length > 0 && (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Recent</div>
              <div className="flex flex-wrap gap-1">
                {recent.map((c) => (
                  <Swatch key={c} c={c} close={close} />
                ))}
              </div>
            </div>
          )}
          <div className="flex items-center gap-1.5 border-t border-zinc-100 pt-2.5 dark:border-zinc-800">
            <span className="size-7 shrink-0 rounded-md border border-black/10 dark:border-white/10" style={{ background: /^#[0-9a-f]{6}$/i.test(hex) ? hex : value }} />
            <input
              value={hex}
              onChange={(e) => {
                let v = e.target.value.trim();
                if (v && !v.startsWith('#')) v = '#' + v;
                setHex(v.slice(0, 7));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && /^#[0-9a-f]{6}$/i.test(hex)) pick(hex, close);
              }}
              spellCheck={false}
              className={cx('h-7 w-0 flex-1 rounded-md border bg-transparent px-2 font-mono text-xs uppercase outline-none', /^#[0-9a-f]{6}$/i.test(hex) ? 'border-zinc-200 focus:border-brand-500 dark:border-zinc-700' : 'border-red-400')}
              placeholder="#RRGGBB"
            />
            <input ref={native} type="color" value={/^#[0-9a-f]{6}$/i.test(hex) ? hex : value} onChange={(e) => setHex(e.target.value)} className="sr-only" tabIndex={-1} />
            <button type="button" onClick={() => native.current?.click()} className="h-7 rounded-md border border-zinc-200 px-2 text-xs text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800" title="Open the system colour picker">
              Custom
            </button>
            <button type="button" disabled={!/^#[0-9a-f]{6}$/i.test(hex)} onClick={() => pick(hex, close)} className="h-7 rounded-md bg-brand-600 px-2.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-40">
              Apply
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}

export type { Issue, State, Label };
export { ArrowUp, ArrowDown };
