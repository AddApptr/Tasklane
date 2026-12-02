// Emoji: full Unicode set (emojibase, MIT) loaded on demand, a searchable picker, and `:shortcode` autocomplete for textareas.
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Smile } from 'lucide-react';
import { Popover, cx } from '../ui';

export interface Emoji {
  u: string;
  label: string;
  group: number;
  /** GitHub/Slack-style shortcodes, without colons. */
  sc: string[];
  tags: string[];
  skins?: string[];
}
export interface EmojiData {
  list: Emoji[];
  byShortcode: Map<string, Emoji>;
}

const GROUPS: { id: number; label: string; icon: string }[] = [
  { id: 0, label: 'Smileys & emotion', icon: '😀' },
  { id: 1, label: 'People & body', icon: '👋' },
  { id: 3, label: 'Animals & nature', icon: '🐻' },
  { id: 4, label: 'Food & drink', icon: '🍔' },
  { id: 5, label: 'Travel & places', icon: '✈️' },
  { id: 6, label: 'Activities', icon: '⚽' },
  { id: 7, label: 'Objects', icon: '💡' },
  { id: 8, label: 'Symbols', icon: '🔣' },
  { id: 9, label: 'Flags', icon: '🏁' },
];

let dataPromise: Promise<EmojiData> | null = null;
export function loadEmoji(): Promise<EmojiData> {
  dataPromise ??= Promise.all([import('emojibase-data/en/compact.json'), import('emojibase-data/en/shortcodes/github.json')]).then(([c, s]) => {
    const compact = (c.default ?? c) as unknown as { hexcode: string; label: string; unicode: string; group?: number; order?: number; tags?: string[]; skins?: { unicode: string }[] }[];
    const codes = (s.default ?? s) as unknown as Record<string, string | string[]>;
    const list: Emoji[] = compact
      .filter((e) => e.group !== undefined && e.group !== 2)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((e) => {
        const sc = codes[e.hexcode];
        return { u: e.unicode, label: e.label, group: e.group!, sc: sc ? (Array.isArray(sc) ? sc : [sc]) : [], tags: e.tags ?? [], skins: e.skins?.map((k) => k.unicode) };
      });
    const byShortcode = new Map<string, Emoji>();
    for (const e of list) for (const k of e.sc) byShortcode.set(k, e);
    return { list, byShortcode };
  });
  return dataPromise;
}

export function useEmojiData() {
  const [data, setData] = useState<EmojiData | null>(null);
  useEffect(() => {
    let live = true;
    loadEmoji().then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, []);
  return data;
}

export function searchEmoji(data: EmojiData, q: string, limit = Infinity): Emoji[] {
  const terms = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const scored: { e: Emoji; s: number }[] = [];
  for (const e of data.list) {
    let s = 0;
    for (const t of terms) {
      const sc = e.sc.some((k) => k === t) ? 6 : e.sc.some((k) => k.startsWith(t)) ? 4 : e.sc.some((k) => k.includes(t)) ? 2 : 0;
      const lab = e.label.toLowerCase().startsWith(t) ? 3 : e.label.toLowerCase().includes(t) ? 2 : 0;
      const tag = e.tags.some((k) => k.startsWith(t)) ? 1 : 0;
      const best = Math.max(sc, lab, tag);
      if (!best) {
        s = 0;
        break;
      }
      s += best;
    }
    if (s) scored.push({ e, s });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.e);
}

// ---------- Preferences: recent + skin tone ----------
const RECENT = 'tl-recent-emoji';
const TONE = 'tl-emoji-tone';
const readJSON = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : d;
  } catch {
    return d;
  }
};
const writeJSON = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};
export const recentEmoji = () => readJSON<string[]>(RECENT, ['👍', '🎉', '❤️', '😄', '🚀', '👀', '✅', '🔥']);
const pushRecent = (u: string) => writeJSON(RECENT, [u, ...recentEmoji().filter((x) => x !== u)].slice(0, 24));
const TONES = ['', '🏻', '🏼', '🏽', '🏾', '🏿'];
const withTone = (e: Emoji, tone: number) => (tone && e.skins?.[tone - 1]) || e.u;
/** The character to insert for a chosen emoji: applies the saved skin tone and records it as recently used. */
export function pickEmoji(e: Emoji): string {
  const u = withTone(e, readJSON(TONE, 0));
  pushRecent(u);
  return u;
}

// ---------- Picker ----------
/** Searchable emoji grid with categories, recents and skin tone. Calls onPick with the chosen character(s). */
export function EmojiPicker({ onPick, autoFocus = true }: { onPick: (emoji: string) => void; autoFocus?: boolean }) {
  const data = useEmojiData();
  const [q, setQ] = useState('');
  const [tone, setToneState] = useState<number>(() => readJSON(TONE, 0));
  const [hover, setHover] = useState<Emoji | null>(null);
  const [toneOpen, setToneOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const recents = useMemo(() => recentEmoji(), []);
  const results = useMemo(() => (data && q.trim() ? searchEmoji(data, q, 200) : null), [data, q]);
  const groups = useMemo(() => {
    const m = new Map<number, Emoji[]>();
    for (const e of data?.list ?? []) m.set(e.group, [...(m.get(e.group) ?? []), e]);
    return m;
  }, [data]);
  const byChar = useMemo(() => new Map((data?.list ?? []).map((e) => [e.u, e])), [data]);

  const pick = (e: Emoji | string) => {
    const u = typeof e === 'string' ? e : withTone(e, tone);
    pushRecent(u);
    onPick(u);
  };
  const cell = (e: Emoji, key: string) => (
    <button
      type="button"
      key={key}
      onClick={() => pick(e)}
      onMouseEnter={() => setHover(e)}
      className="flex size-8 items-center justify-center rounded-md text-[20px] leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800"
      title={e.sc[0] ? `:${e.sc[0]}:` : e.label}
    >
      {withTone(e, tone)}
    </button>
  );
  const jump = (id: string) => scroller.current?.querySelector<HTMLElement>(`[data-group="${id}"]`)?.scrollIntoView({ block: 'start' });

  return (
    <div className="flex w-[336px] flex-col" onMouseDown={(e) => e.preventDefault()}>
      <div className="flex items-center gap-1.5 p-2 pb-1.5">
        <input
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && results?.[0]) {
              e.preventDefault();
              pick(results[0]);
            }
          }}
          placeholder="Search emoji"
          className="h-8 min-w-0 flex-1 rounded-md border border-zinc-200 bg-transparent px-2.5 text-[13px] outline-none focus:border-brand-500 dark:border-zinc-700"
        />
        <div className="relative">
          <button type="button" onClick={() => setToneOpen(!toneOpen)} className="flex size-8 items-center justify-center rounded-md text-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" title="Skin tone">
            {'✋' + TONES[tone]}
          </button>
          {toneOpen && (
            <div className="absolute right-0 top-full z-10 mt-1 flex gap-0.5 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
              {TONES.map((t, i) => (
                <button
                  type="button"
                  key={i}
                  onClick={() => {
                    setToneState(i);
                    writeJSON(TONE, i);
                    setToneOpen(false);
                  }}
                  className={cx('flex size-7 items-center justify-center rounded text-lg hover:bg-zinc-100 dark:hover:bg-zinc-800', i === tone && 'bg-brand-50 dark:bg-brand-600/20')}
                >
                  {'✋' + t}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {!results && (
        <div className="flex justify-between border-b border-zinc-100 px-2 pb-1 dark:border-zinc-800">
          <button type="button" onClick={() => jump('recent')} className="rounded p-1 text-base opacity-70 hover:bg-zinc-100 hover:opacity-100 dark:hover:bg-zinc-800" title="Recent">🕘</button>
          {GROUPS.map((g) => (
            <button type="button" key={g.id} onClick={() => jump(String(g.id))} className="rounded p-1 text-base opacity-70 hover:bg-zinc-100 hover:opacity-100 dark:hover:bg-zinc-800" title={g.label}>
              {g.icon}
            </button>
          ))}
        </div>
      )}
      <div ref={scroller} className="h-64 overflow-y-auto px-1.5 py-1 scrollbar-thin">
        {!data ? (
          <div className="flex h-full items-center justify-center text-xs text-zinc-400">Loading emoji…</div>
        ) : results ? (
          results.length ? (
            <div className="grid grid-cols-9">{results.map((e) => cell(e, e.u))}</div>
          ) : (
            <div className="py-10 text-center text-xs text-zinc-400">No emoji match “{q}”</div>
          )
        ) : (
          <>
            <div data-group="recent" className="sticky top-0 z-[1] bg-white/95 px-1 py-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400 dark:bg-zinc-900/95">Recent</div>
            <div className="grid grid-cols-9">
              {recents.map((u) => {
                const e = byChar.get(u);
                return e ? (
                  cell({ ...e, u, skins: undefined }, `r-${u}`)
                ) : (
                  <button type="button" key={`r-${u}`} onClick={() => pick(u)} className="flex size-8 items-center justify-center rounded-md text-[20px] leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    {u}
                  </button>
                );
              })}
            </div>
            {GROUPS.map((g) => (
              <div key={g.id}>
                <div data-group={g.id} className="sticky top-0 z-[1] bg-white/95 px-1 py-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400 dark:bg-zinc-900/95">
                  {g.label}
                </div>
                <div className="grid grid-cols-9">{(groups.get(g.id) ?? []).map((e) => cell(e, e.u))}</div>
              </div>
            ))}
          </>
        )}
      </div>
      <div className="flex h-9 items-center gap-2 border-t border-zinc-100 px-2.5 text-xs dark:border-zinc-800">
        {hover ? (
          <>
            <span className="text-xl leading-none">{withTone(hover, tone)}</span>
            <span className="truncate font-medium capitalize">{hover.label}</span>
            {hover.sc[0] && <span className="ml-auto shrink-0 font-mono text-zinc-400">:{hover.sc[0]}:</span>}
          </>
        ) : (
          <span className="text-zinc-400">Tip: type :name in the editor, e.g. :rocket</span>
        )}
      </div>
    </div>
  );
}

/** Smiley button that opens the picker in a popover. */
export function EmojiButton({ onPick, className, title = 'Insert emoji', children, align = 'start' }: { onPick: (e: string) => void; className?: string; title?: string; children?: ReactNode; align?: 'start' | 'end' }) {
  return (
    <Popover
      width={336}
      align={align}
      trigger={({ toggle }) => (
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={toggle} title={title} className={cx('inline-flex items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200', className ?? 'size-6')}>
          {children ?? <Smile className="size-4" />}
        </button>
      )}
    >
      {(close) => (
        <EmojiPicker
          onPick={(e) => {
            onPick(e);
            close();
          }}
        />
      )}
    </Popover>
  );
}

// ---------- Textarea integration ----------
/** Insert text at the textarea's caret (replacing the selection) and put the caret after it. */
export function insertAtCaret(el: HTMLTextAreaElement | null, value: string, text: string, onChange: (v: string) => void, replaceBefore = 0) {
  const start = el ? el.selectionStart : value.length;
  const end = el ? el.selectionEnd : value.length;
  const next = value.slice(0, start - replaceBefore) + text + value.slice(end);
  onChange(next);
  const caret = start - replaceBefore + text.length;
  requestAnimationFrame(() => {
    if (!el) return;
    el.focus();
    el.setSelectionRange(caret, caret);
  });
}

/** Viewport coordinates of a caret position in a textarea (mirror-div technique). */
export function caretRect(el: HTMLTextAreaElement, pos: number): { left: number; top: number; height: number } {
  const cs = getComputedStyle(el);
  const div = document.createElement('div');
  for (const p of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'tabSize'] as const)
    (div.style as any)[p] = (cs as any)[p];
  Object.assign(div.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: '0', left: '-9999px' });
  div.textContent = el.value.slice(0, pos);
  const mark = document.createElement('span');
  mark.textContent = el.value.slice(pos) || '.';
  div.appendChild(mark);
  document.body.appendChild(div);
  const r = el.getBoundingClientRect();
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  const out = { left: r.left + mark.offsetLeft - el.scrollLeft, top: r.top + mark.offsetTop - el.scrollTop, height: lh };
  document.body.removeChild(div);
  return out;
}

const SHORTCODE_BEFORE_CARET = /(?:^|[\s(])(:([a-z0-9_+-]{2,}))$/i;

/**
 * `:shortcode` autocomplete for a textarea. Wire `onInput` after every change/click, give `onKeyDown` first go at
 * key presses (it returns true when it handled one), and render `popup` inside a `relative` wrapper.
 */
export function useEmojiAutocomplete(ref: RefObject<HTMLTextAreaElement | null>, value: string, onChange: (v: string) => void) {
  const [query, setQuery] = useState<string | null>(null);
  const [at, setAt] = useState<{ left: number; top: number; height: number } | null>(null);
  const [hi, setHi] = useState(0);
  const [data, setData] = useState<EmojiData | null>(null);
  const matches = useMemo(() => (data && query ? searchEmoji(data, query, 8) : []), [data, query]);
  const tone = readJSON(TONE, 0);

  const onInput = (text: string, caret: number) => {
    const m = SHORTCODE_BEFORE_CARET.exec(text.slice(0, caret));
    if (!m) return setQuery(null);
    if (!data) loadEmoji().then(setData);
    setQuery(m[2].toLowerCase());
    setHi(0);
    if (ref.current) setAt(caretRect(ref.current, caret - m[2].length - 1));
  };
  const choose = (e: Emoji) => {
    const u = withTone(e, tone);
    pushRecent(u);
    insertAtCaret(ref.current, value, u + ' ', onChange, (query?.length ?? 0) + 1);
    setQuery(null);
  };
  const open = query !== null && matches.length > 0;
  const onKeyDown = (e: React.KeyboardEvent): boolean => {
    // Typing the closing colon of an exact shortcode (":tada:") converts it straight away.
    if (e.key === ':' && query && data?.byShortcode.has(query)) {
      e.preventDefault();
      choose(data.byShortcode.get(query)!);
      return true;
    }
    if (!open) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => (e.key === 'ArrowDown' ? (h + 1) % matches.length : (h - 1 + matches.length) % matches.length));
      return true;
    }
    if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
      e.preventDefault();
      choose(matches[hi]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setQuery(null);
      return true;
    }
    return false;
  };
  const width = 288;
  const below = at ? at.top + at.height + 8 + 300 < window.innerHeight : true;
  const style: React.CSSProperties = at
    ? { position: 'fixed', left: Math.max(8, Math.min(at.left, window.innerWidth - width - 8)), width, ...(below ? { top: at.top + at.height + 4 } : { bottom: window.innerHeight - at.top + 4 }) }
    : { position: 'fixed', width };
  const popup = open ? createPortal(
    // The `fixed` class (not only the inline position) is what tells the peek panel this portal belongs to it.
    <div style={style} className="fixed z-[100] rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
      <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Emoji matching :{query}</div>
      {matches.map((m, i) => (
        <button
          type="button"
          key={m.u}
          onMouseDown={(ev) => {
            ev.preventDefault();
            choose(m);
          }}
          onMouseEnter={() => setHi(i)}
          className={cx('flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm', i === hi && 'bg-zinc-100 dark:bg-zinc-800')}
        >
          <span className="w-6 text-center text-lg leading-none">{withTone(m, tone)}</span>
          <span className="truncate font-mono text-xs">:{m.sc[0] ?? m.label.replace(/\s+/g, '_')}:</span>
          <span className="ml-auto truncate text-[11px] capitalize text-zinc-400">{m.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  ) : null;
  return { onInput, onKeyDown, popup, close: () => setQuery(null) };
}
