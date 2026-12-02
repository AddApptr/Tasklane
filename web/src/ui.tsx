import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bold,
  Bookmark,
  Bug,
  Check,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleDot,
  Code,
  Heading,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Layers,
  Lightbulb,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  SignalHigh,
  SignalLow,
  SignalMedium,
  SquareCheck,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { Issue, IssueType, Label, Priority, State, StateCategory, User } from './api';
import { EmojiButton, caretRect, insertAtCaret, useEmojiAutocomplete } from './components/emoji';
import { HIGHLIGHT_RE, TABLE_TEMPLATE, continueList, indentList, insertBlock, insertLink, isUrl, toggleBlock, toggleCodeBlock, toggleTask, toggleWrap, type Sel } from './mdEditing';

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
  const I = { bug: Bug, story: Bookmark, epic: Zap, subtask: Layers, task: SquareCheck, research: Lightbulb, maintenance: Wrench }[type.icon] ?? SquareCheck;
  return <I className={className} style={style} />;
}

/** The Tasklane mark (same drawing as the built-in favicon in index.html): three lanes on a brand-coloured rounded square. */
export function LogoMark({ className = 'size-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cx('shrink-0', className)} aria-hidden>
      <rect width="32" height="32" rx="8" className="fill-brand-600" />
      <path d="M8 11h16M8 16h11M8 21h7" stroke="white" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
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
        <button
          type="button"
          title={`Remove ${label.name}`}
          aria-label={`Remove ${label.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
        >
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
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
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
  /** Listed only once something is typed into the search (e.g. completed sprints): available, but not in the way. */
  searchOnly?: boolean;
}

/** Searchable single/multi select used for every issue property. */
export function SelectMenu<T extends string>({ options, value, onChange, multi, placeholder = 'Search…', onCreate }: { options: Option<T>[]; value: T | T[] | null; onChange: (v: any) => void; multi?: boolean; placeholder?: string; onCreate?: (name: string) => void }) {
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const filtered = useMemo(() => options.filter((o) => (!o.searchOnly || q.trim()) && o.label.toLowerCase().includes(q.toLowerCase())), [options, q]);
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
/** `dismissable={false}`: clicking the backdrop or pressing Escape does nothing; only explicit buttons close it. */
export function Modal({ open, onClose, children, width = 640, title, dismissable = true }: { open: boolean; onClose: () => void; children: ReactNode; width?: number; title?: ReactNode; dismissable?: boolean }) {
  useEffect(() => {
    if (!open || !dismissable) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose, dismissable]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 p-4 pt-[10vh] backdrop-blur-[1px]" onMouseDown={dismissable ? onClose : undefined}>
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
// ==text== renders as a highlight (<mark>).
marked.use({
  extensions: [
    {
      name: 'highlight',
      level: 'inline',
      start: (src: string) => {
        const i = src.indexOf('==');
        return i === -1 ? undefined : i;
      },
      tokenizer(src: string) {
        const m = HIGHLIGHT_RE.exec(src);
        if (m) return { type: 'highlight', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
        return undefined;
      },
      renderer(token) {
        return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
      },
    },
  ],
});
/** Render markdown safely; issue keys like CORE-12 become links. */
export function renderMarkdownHtml(text: string): string {
  const linked = text.replace(/(^|[\s(])([A-Z][A-Z0-9]{1,9}-\d+)\b/g, '$1[$2](/issue/$2)');
  return DOMPurify.sanitize(marked.parse(linked, { async: false }) as string, { ADD_ATTR: ['target'] });
}
const MENTION_CLASS = 'rounded bg-brand-50 px-1 py-px font-medium text-brand-700 dark:bg-brand-500/15 dark:text-brand-300';
/**
 * Show `@handle` of a known user as a highlighted `@Full Name`, so the writer sees that the mention took. Same rule
 * as the server (handle = email local part, at the start or after whitespace); code and links are left alone.
 */
export function highlightMentions(html: string, users: User[]): string {
  if (!html.includes('@') || !users.length) return html;
  const byHandle = new Map(users.map((u) => [u.email.split('@')[0].toLowerCase(), u]));
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const n = walker.currentNode as Text;
    if (n.data.includes('@') && !n.parentElement?.closest('code, pre, a')) nodes.push(n);
  }
  for (const n of nodes) {
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of n.data.matchAll(/(^|\s)@([a-zA-Z0-9._-]+)/g)) {
      const handle = m[2].replace(/[.]+$/, '');
      const u = byHandle.get(handle.toLowerCase());
      if (!u) continue;
      const at = m.index + m[1].length;
      frag.append(n.data.slice(last, at));
      const chip = document.createElement('span');
      chip.className = MENTION_CLASS;
      chip.title = u.email;
      chip.textContent = '@' + u.name;
      frag.append(chip);
      last = at + 1 + handle.length;
    }
    if (!last) continue;
    frag.append(n.data.slice(last));
    n.replaceWith(frag);
  }
  return tpl.innerHTML;
}
/**
 * Rendered markdown. With `onChange`, checklist boxes can be ticked right here: it receives the markdown with that
 * one item changed (the caller saves it).
 */
export function Markdown({ text, className, onChange, mentionUsers }: { text: string; className?: string; onChange?: (next: string) => void; mentionUsers?: User[] }) {
  const html = useMemo(() => {
    const out = mentionUsers ? highlightMentions(renderMarkdownHtml(text), mentionUsers) : renderMarkdownHtml(text);
    // The renderer writes checklist boxes as disabled inputs.
    return onChange ? out.replace(/(<input\b[^>]*?)\sdisabled(="")?/g, '$1') : out;
  }, [text, !!onChange, mentionUsers]); // eslint-disable-line react-hooks/exhaustive-deps
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.target as HTMLInputElement;
    if (!onChange || box.tagName !== 'INPUT' || box.type !== 'checkbox') return;
    const boxes = [...e.currentTarget.querySelectorAll('input[type=checkbox]')];
    const next = toggleTask(text, boxes.indexOf(box), box.checked, boxes.length);
    if (next === null) {
      // Source and rendering disagree about which lines are checklist items: leave it to the editor.
      e.preventDefault();
      toast('Could not tick this box here. Edit the text to change it.');
      return;
    }
    onChange(next);
  };
  return <div className={cx('prose-tl', onChange && 'prose-tl-tasks', className)} onClick={onChange ? onClick : undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}

type MdEdit = (s: Sel) => Sel | null;

/** Scroll a textarea so its caret is inside the visible part (setSelectionRange alone does not scroll). */
function revealCaret(el: HTMLTextAreaElement) {
  if (el.scrollHeight <= el.clientHeight) return;
  const c = caretRect(el, el.selectionEnd);
  const r = el.getBoundingClientRect();
  const pad = c.height;
  if (c.top + c.height > r.bottom - pad) el.scrollTop += c.top + c.height - (r.bottom - pad);
  else if (c.top < r.top + pad) el.scrollTop -= r.top + pad - c.top;
}

/**
 * Size a textarea to its content: it starts at its `rows`, grows up to `maxVh` percent of the window height and only
 * then scrolls inside. `remountKey` re-runs the sizing when the textarea is mounted again (write/preview tabs).
 */
export function useAutoGrow(ta: RefObject<HTMLTextAreaElement | null>, value: string, remountKey?: unknown, maxVh = 65) {
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    // Measuring needs height:auto, which shortens the page for a moment; put the scroll offsets back afterwards.
    const scrolled: [Element, number][] = [];
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollTop) scrolled.push([p, p.scrollTop]);
    const inner = el.scrollTop;
    const max = Math.round((window.innerHeight * maxVh) / 100);
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = 'auto';
    const want = el.scrollHeight + border;
    el.style.height = Math.min(want, max) + 'px';
    el.style.overflowY = want > max ? 'auto' : 'hidden';
    el.scrollTop = inner;
    for (const [p, top] of scrolled) p.scrollTop = top;
    if (document.activeElement === el) revealCaret(el);
  }, [ta, value, remountKey, maxVh]);
}

/**
 * Formatting commands for a markdown textarea. Edits go through `execCommand('insertText')` so the browser's own
 * undo/redo keeps working; `onChange` is the fallback where that is unavailable.
 */
export function useMarkdownEditing(ta: RefObject<HTMLTextAreaElement | null>, onChange: (v: string) => void) {
  const run = (fn: MdEdit): boolean => {
    const el = ta.current;
    if (!el) return false;
    const before = el.value;
    const r = fn({ value: before, start: el.selectionStart, end: el.selectionEnd });
    if (!r) return false;
    el.focus();
    if (r.value !== before) {
      // Replace only the span that differs.
      let p = 0;
      const max = Math.min(before.length, r.value.length);
      while (p < max && before[p] === r.value[p]) p++;
      let q = 0;
      while (q < max - p && before[before.length - 1 - q] === r.value[r.value.length - 1 - q]) q++;
      const insert = r.value.slice(p, r.value.length - q);
      el.setSelectionRange(p, before.length - q);
      let ok = false;
      try {
        ok = insert ? document.execCommand('insertText', false, insert) : document.execCommand('delete');
      } catch {
        ok = false;
      }
      if (!ok || el.value !== r.value) onChange(r.value);
    }
    const place = () => {
      if (el.value !== r.value) return;
      el.setSelectionRange(r.start, r.end);
      revealCaret(el);
    };
    place();
    requestAnimationFrame(place);
    return true;
  };

  /** Shortcuts and list editing; true when the key was handled. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const mod = e.metaKey || e.ctrlKey;
    let fn: MdEdit | null = null;
    if (mod && !e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === 'b') fn = (s) => toggleWrap(s, '**');
      else if (k === 'i') fn = (s) => toggleWrap(s, '_');
      else if (k === 'k') fn = (s) => insertLink(s);
    } else if (mod && !e.altKey && e.shiftKey) {
      // e.code: the shifted digit keys produce different characters per keyboard layout.
      if (e.code === 'Digit7') fn = (s) => toggleBlock(s, 'ordered');
      else if (e.code === 'Digit8') fn = (s) => toggleBlock(s, 'bullet');
      else if (e.code === 'Digit9') fn = (s) => toggleBlock(s, 'task');
      else if (e.code === 'KeyX') fn = (s) => toggleWrap(s, '~~');
      else if (e.code === 'KeyH') fn = (s) => toggleWrap(s, '==');
      else if (e.code === 'KeyM') fn = (s) => toggleWrap(s, '`', '`', 'code');
    } else if (e.key === 'Enter' && !mod && !e.altKey && !e.shiftKey && !e.nativeEvent.isComposing) {
      fn = continueList;
    } else if (e.key === 'Tab' && !mod && !e.altKey) {
      fn = (s) => indentList(s, e.shiftKey);
    }
    if (!fn) return false;
    // Decide before touching the DOM, so an edit that does not apply leaves the key to the browser.
    const el = ta.current;
    if (!el || !fn({ value: el.value, start: el.selectionStart, end: el.selectionEnd })) return false;
    e.preventDefault();
    run(fn);
    return true;
  };

  /** Pasting a URL over selected text turns the selection into a link. */
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (el.selectionStart === el.selectionEnd) return;
    const text = e.clipboardData.getData('text/plain').trim();
    if (!isUrl(text) || isUrl(el.value.slice(el.selectionStart, el.selectionEnd))) return;
    e.preventDefault();
    run((s) => insertLink(s, text));
  };

  return { run, onKeyDown, onPaste };
}

const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

/** Formatting buttons for a markdown textarea; `run` comes from useMarkdownEditing. */
export function MarkdownToolbar({ run, className }: { run: (fn: MdEdit) => boolean; className?: string }) {
  const btn = 'inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200';
  const B = ({ title, fn, children }: { title: string; fn: MdEdit; children: ReactNode }) => (
    // preventDefault on mousedown keeps focus and selection in the textarea.
    <button type="button" title={title} aria-label={title} onMouseDown={(e) => e.preventDefault()} onClick={() => run(fn)} className={btn}>
      {children}
    </button>
  );
  const sep = <span className="mx-0.5 h-4 w-px shrink-0 bg-zinc-200 dark:bg-zinc-700" />;
  const i = 'size-3.5';
  return (
    <div className={cx('flex flex-wrap items-center gap-0.5', className)} role="toolbar" aria-label="Formatting">
      <Popover
        width={170}
        trigger={({ toggle }) => (
          <button type="button" title="Text style" aria-label="Text style" onMouseDown={(e) => e.preventDefault()} onClick={toggle} className={btn}>
            <Heading className={i} />
          </button>
        )}
      >
        {(close) => (
          <div className="p-1">
            {(
              [
                ['Normal text', null, 'text-sm'],
                ['Heading 1', 'h1', 'text-lg font-semibold'],
                ['Heading 2', 'h2', 'text-base font-semibold'],
                ['Heading 3', 'h3', 'text-sm font-semibold'],
              ] as const
            ).map(([label, kind, cls]) => (
              <MenuItem
                key={label}
                onClick={() => {
                  close();
                  run((s) => toggleBlock(s, kind));
                }}
              >
                <span className={cls}>{label}</span>
              </MenuItem>
            ))}
          </div>
        )}
      </Popover>
      {sep}
      <B title={`Bold (${MOD}B)`} fn={(s) => toggleWrap(s, '**')}><Bold className={i} /></B>
      <B title={`Italic (${MOD}I)`} fn={(s) => toggleWrap(s, '_')}><Italic className={i} /></B>
      <B title={`Strikethrough (${MOD}Shift+X)`} fn={(s) => toggleWrap(s, '~~')}><Strikethrough className={i} /></B>
      <B title={`Highlight (${MOD}Shift+H)`} fn={(s) => toggleWrap(s, '==')}><Highlighter className={i} /></B>
      {sep}
      <B title={`Bulleted list (${MOD}Shift+8)`} fn={(s) => toggleBlock(s, 'bullet')}><List className={i} /></B>
      <B title={`Numbered list (${MOD}Shift+7)`} fn={(s) => toggleBlock(s, 'ordered')}><ListOrdered className={i} /></B>
      <B title={`Checklist (${MOD}Shift+9)`} fn={(s) => toggleBlock(s, 'task')}><ListChecks className={i} /></B>
      {sep}
      <B title={`Link (${MOD}K)`} fn={(s) => insertLink(s)}><Link className={i} /></B>
      <B title={`Inline code (${MOD}Shift+M)`} fn={(s) => toggleWrap(s, '`', '`', 'code')}><Code className={i} /></B>
      <B title="Code block" fn={toggleCodeBlock}><SquareCode className={i} /></B>
      <B title="Quote" fn={(s) => toggleBlock(s, 'quote')}><TextQuote className={i} /></B>
      <B title="Table" fn={(s) => insertBlock(s, TABLE_TEMPLATE, 2, 8)}><Table className={i} /></B>
      <B title="Divider" fn={(s) => insertBlock(s, '---')}><Minus className={i} /></B>
    </div>
  );
}

/** `@name` autocomplete for a markdown textarea (handle = email local part). Same wiring as useEmojiAutocomplete. */
function useMentionAutocomplete(ref: RefObject<HTMLTextAreaElement | null>, value: string, onChange: (v: string) => void, users: User[] | undefined) {
  const [mention, setMention] = useState<{ q: string; start: number } | null>(null);
  const [hi, setHi] = useState(0);
  const candidates = useMemo(() => {
    if (!mention || !users) return [];
    const q = mention.q.toLowerCase();
    return users.filter((u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().startsWith(q)).slice(0, 6);
  }, [mention, users]);
  const onInput = (text: string, caret: number) => {
    const m = users ? /(^|\s)@([a-zA-Z0-9._-]*)$/.exec(text.slice(0, caret)) : null;
    setMention(m ? { q: m[2], start: caret - m[2].length - 1 } : null);
    setHi(0);
  };
  const insert = (u: User) => {
    const el = ref.current;
    if (!mention || !el) return;
    const handle = u.email.split('@')[0];
    onChange(value.slice(0, mention.start) + '@' + handle + ' ' + value.slice(el.selectionStart));
    const pos = mention.start + handle.length + 2;
    setMention(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };
  const onKeyDown = (e: React.KeyboardEvent): boolean => {
    if (!mention || !candidates.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => (e.key === 'ArrowDown' ? Math.min(h + 1, candidates.length - 1) : Math.max(h - 1, 0)));
      return true;
    }
    if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
      e.preventDefault();
      insert(candidates[hi]);
      return true;
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      setMention(null);
      return true;
    }
    return false;
  };
  const popup =
    mention && candidates.length > 0 ? (
      <div className="absolute bottom-full left-2 z-20 mb-1 w-64 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
        {candidates.map((u, i) => (
          <button
            type="button"
            key={u.id}
            onMouseDown={(e) => {
              e.preventDefault();
              insert(u);
            }}
            onMouseEnter={() => setHi(i)}
            className={cx('flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm', i === hi && 'bg-zinc-100 dark:bg-zinc-800')}
          >
            <Avatar user={u} size={18} />
            <span className="truncate">{u.name}</span>
            <span className="ml-auto text-xs text-zinc-400">@{u.email.split('@')[0]}</span>
          </button>
        ))}
      </div>
    ) : null;
  return { onInput, onKeyDown, popup, close: () => setMention(null) };
}

// The rich-text editor (Tiptap) is a separate chunk, loaded the first time an editor opens.
const RichEditor = lazy(() => import('./components/RichEditor'));
type EditorMode = 'rich' | 'markdown';
const EDITOR_MODE_KEY = 'tl-editor-mode';
const savedEditorMode = (): EditorMode => {
  try {
    return localStorage.getItem(EDITOR_MODE_KEY) === 'markdown' ? 'markdown' : 'rich';
  } catch {
    return 'rich';
  }
};

/** What an editor gets back for a file it handed over to be stored. */
export type UploadedFile = { url: string; name: string; image: boolean };
/** Stores a file that was dropped, pasted or picked in an editor. Rejects (with a message to show) when it cannot. */
export type FileUploader = (file: File) => Promise<UploadedFile>;
/** The image types the server serves inline, so the only ones that can be embedded. */
export const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp)$/;
/** What the toolbar's file picker offers: the images that can be embedded, and PDFs, which go into the text as a link. */
export const PICKER_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,application/pdf,.pdf';
/** A file name as link text or alt text: without the characters that would end either early. */
export const fileLabel = (name: string) => name.replace(/[[\]\\\s]+/g, ' ').trim() || 'file';
/** Markdown for an uploaded file: the image itself, or a link for every other kind of file. */
export const uploadedMarkdown = (f: UploadedFile) => `${f.image ? '!' : ''}[${fileLabel(f.name)}](${f.url})`;
const isFileDrag = (e: { dataTransfer: DataTransfer | null }) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
/** Files on the clipboard that are the whole point of the paste (a screenshot), not a picture that comes along with copied text or cells. */
export const pastedFiles = (data: DataTransfer | null): File[] => (data && data.files.length && !data.getData('text/plain') ? Array.from(data.files) : []);

type MarkdownEditorProps = {
  value: string;
  onChange: (v: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  minRows?: number;
  autoFocus?: boolean;
  mentionUsers?: User[];
  /** With it the editor takes files: an image button in the toolbar, pasted screenshots, files dropped on it. */
  uploadFile?: FileUploader;
};
/** The editor that is mounted puts its "insert these files at the caret" here, for drops that land beside the text (toolbar, padding). */
type FileSink = { current: ((files: File[]) => void) | null };

/**
 * Editor for markdown fields (descriptions, comments). Opens as rich text; "Markdown" switches to the source with
 * write/preview tabs, and the choice is remembered. Text the rich editor would reformat opens as markdown.
 * ⌘/Ctrl+Enter submits in both.
 */
export function MarkdownEditor(props: MarkdownEditorProps) {
  const [mode, setModeState] = useState<EditorMode>(savedEditorMode);
  /** The rich editor declined this text (it would not survive a round trip); `force` overrides that. */
  const [unsafe, setUnsafe] = useState(false);
  const [force, setForce] = useState(false);
  const setMode = (m: EditorMode) => {
    setModeState(m);
    try {
      localStorage.setItem(EDITOR_MODE_KEY, m);
    } catch {
      /* private mode: the choice just is not remembered */
    }
  };
  const switchBtn = 'rounded px-1.5 py-0.5 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200';
  const rich = mode === 'rich' && (!unsafe || force);
  const sink = useRef<((files: File[]) => void) | null>(null);
  const [over, setOver] = useState(false);
  const takesFiles = !!props.uploadFile;
  return (
    <div
      // `data-file-drop` tells a surrounding drop zone (the issue panel) that files dropped here are not its to attach.
      data-file-drop={takesFiles ? '' : undefined}
      onDragOver={(e) => {
        if (!takesFiles || !isFileDrag(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (!takesFiles || !isFileDrag(e)) return;
        // Already prevented: the rich editor took the drop and placed the files where they were dropped.
        const handled = e.defaultPrevented;
        e.preventDefault();
        if (!handled) sink.current?.(Array.from(e.dataTransfer.files));
      }}
      className={cx('relative rounded-md border border-zinc-200 focus-within:border-brand-500 dark:border-zinc-700', over && 'border-brand-500 ring-2 ring-brand-500')}
    >
      {over && <div className="pointer-events-none absolute right-2 top-9 z-10 rounded bg-brand-600 px-2 py-0.5 text-xs font-medium text-white shadow">Drop to insert here</div>}
      {rich ? (
        <Suspense fallback={<div className="flex items-center gap-2 px-3 py-2 text-sm text-zinc-400" style={{ minHeight: (props.minRows ?? 6) * 24 + 48 }}><Spinner className="size-3" /> Loading editor…</div>}>
          <RichEditor
            {...props}
            force={force}
            fileSink={sink}
            onUnsafe={() => setUnsafe(true)}
            trailing={
              <button type="button" className={switchBtn} title="Edit the markdown source" onClick={() => setMode('markdown')}>
                Markdown
              </button>
            }
          />
        </Suspense>
      ) : (
        <SourceEditor
          {...props}
          fileSink={sink}
          notice={mode === 'rich' && unsafe ? 'Opened as Markdown: this text has formatting the rich-text editor would change.' : undefined}
          trailing={
            <button
              type="button"
              className={switchBtn}
              title={unsafe ? 'Open in the rich-text editor anyway (some formatting will be rewritten)' : 'Switch to the rich-text editor'}
              onClick={() => {
                setForce(true);
                setMode('rich');
              }}
            >
              Rich text
            </button>
          }
        />
      )}
    </div>
  );
}

/** The markdown source: formatting toolbar and write/preview tabs over a textarea. */
function SourceEditor({ value, onChange, onSubmit, placeholder, minRows = 6, autoFocus, mentionUsers, trailing, notice, uploadFile, fileSink }: MarkdownEditorProps & { trailing?: ReactNode; notice?: string; fileSink?: FileSink }) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const ta = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  /** The text as it is when an upload finishes, which is later than when it started. */
  const latest = useRef(value);
  latest.current = value;
  const insertFiles = async (files: File[]) => {
    if (!uploadFile || !files.length) return;
    setUploading((n) => n + files.length);
    for (const f of files) {
      try {
        const md = uploadedMarkdown(await uploadFile(f));
        const el = ta.current;
        const text = el ? el.value : latest.current;
        const before = text.slice(0, el ? el.selectionStart : text.length);
        // An image or link of its own, not glued to the word before it.
        insertAtCaret(el, text, (before && !/\s$/.test(before) ? ' ' : '') + md + ' ', onChange);
      } catch (e) {
        toastError(e);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const insert = useRef(insertFiles);
  insert.current = insertFiles;
  useEffect(() => {
    if (!fileSink) return;
    const fn = (files: File[]) => void insert.current(files);
    fileSink.current = fn;
    return () => {
      if (fileSink.current === fn) fileSink.current = null;
    };
  }, [fileSink]);
  const emoji = useEmojiAutocomplete(ta, value, onChange);
  const mention = useMentionAutocomplete(ta, value, onChange, mentionUsers);
  const md = useMarkdownEditing(ta, onChange);
  useAutoGrow(ta, value, tab);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-1 border-b border-zinc-100 px-1.5 pt-1 text-xs dark:border-zinc-800">
        {(['write', 'preview'] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTab(t)} className={cx('rounded-t px-2 py-1 capitalize', tab === t ? 'bg-zinc-100 font-medium dark:bg-zinc-800' : 'text-zinc-500')}>
            {t}
          </button>
        ))}
        {tab === 'write' && (
          <>
            <MarkdownToolbar run={md.run} className="mb-0.5 ml-1" />
            <EmojiButton className="mb-0.5 size-6" onPick={(e) => insertAtCaret(ta.current, value, e, onChange)} />
            {uploadFile && (
              <>
                <button
                  type="button"
                  title="Image or PDF (or paste / drop a file)"
                  aria-label="Image or PDF"
                  disabled={uploading > 0}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => picker.current?.click()}
                  className="mb-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-60 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  {uploading > 0 ? <Spinner className="size-3" /> : <ImageIcon className="size-3.5" />}
                </button>
                <input
                  ref={picker}
                  type="file"
                  accept={PICKER_ACCEPT}
                  multiple
                  hidden
                  onChange={(e) => {
                    void insertFiles(Array.from(e.target.files ?? []));
                    e.target.value = '';
                  }}
                />
              </>
            )}
          </>
        )}
        <span className="mb-0.5 ml-auto flex items-center">{trailing}</span>
      </div>
      {notice && <div className="border-b border-zinc-100 bg-amber-50 px-3 py-1 text-xs text-amber-800 dark:border-zinc-800 dark:bg-amber-950/40 dark:text-amber-200">{notice}</div>}
      {tab === 'write' ? (
        <textarea
          ref={ta}
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            emoji.onInput(e.target.value, e.target.selectionStart);
            mention.onInput(e.target.value, e.target.selectionStart);
          }}
          onClick={(e) => mention.onInput(value, e.currentTarget.selectionStart)}
          onBlur={() => {
            emoji.close();
            mention.close();
          }}
          onPaste={(e) => {
            const files = uploadFile ? pastedFiles(e.clipboardData) : [];
            if (!files.length) return md.onPaste(e);
            e.preventDefault();
            void insertFiles(files);
          }}
          onKeyDown={(e) => {
            if (emoji.onKeyDown(e) || mention.onKeyDown(e)) return;
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onSubmit) {
              e.preventDefault();
              onSubmit();
              return;
            }
            md.onKeyDown(e);
          }}
          rows={minRows}
          placeholder={placeholder}
          className="block w-full resize-none bg-transparent px-3 py-2 font-mono text-[13px] outline-none"
        />
      ) : (
        <div className="min-h-24 px-3 py-2">{value.trim() ? <Markdown text={value} /> : <span className="text-zinc-400">Nothing to preview</span>}</div>
      )}
      {emoji.popup}
      {mention.popup}
    </>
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
/** Colours an epic gets until someone picks one: chosen by its id, so it stays put and neighbours tend to differ. */
const EPIC_DEFAULTS = ['#a855f7', '#3b82f6', '#14b8a6', '#f97316', '#ec4899', '#22c55e', '#6366f1', '#eab308', '#06b6d4', '#ef4444'];
export function epicColor(epic: { id: string; color?: string | null }): string {
  if (epic.color) return epic.color;
  let h = 0;
  for (const ch of epic.id) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return EPIC_DEFAULTS[Math.abs(h) % EPIC_DEFAULTS.length];
}

/** An issue's epic as a small chip in the epic's colour (list rows, board cards, the planning view). */
export function EpicChip({ epic, className, via }: { epic: { id: string; key: string; title: string; color?: string | null }; className?: string; /** Inherited through this parent (its key): dimmed with a dashed edge, like the epic picker. */ via?: string }) {
  const c = epicColor(epic);
  return (
    <span
      className={cx('inline-flex min-w-0 shrink-0 items-center gap-1 truncate rounded px-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-200', via && 'border border-dashed opacity-70', className)}
      style={via ? { background: `${c}14`, borderColor: `${c}80` } : { background: `${c}26`, boxShadow: `inset 0 0 0 1px ${c}40` }}
      title={`Epic: ${epic.key} ${epic.title}${via ? ` (via ${via})` : ''}`}
    >
      <Zap className="size-2.5 shrink-0" style={{ color: c }} fill={c} />
      <span className="truncate">{epic.title}</span>
    </span>
  );
}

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

export function ColorPicker({ value, onChange, showValue, swatchClassName }: { value: string; onChange: (c: string) => void; showValue?: boolean; swatchClassName?: string }) {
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
          <span className={cx('border border-black/10 shadow-inner dark:border-white/10', swatchClassName ?? 'size-6 rounded-md')} style={{ background: value }} />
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
