import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { Extension, InputRule } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { Suggestion } from '@tiptap/suggestion';
import { Markdown } from '@tiptap/markdown';
import { Placeholder } from '@tiptap/extensions';
import { Bold, Code, Heading, Highlighter, Image as ImageIcon, Italic, Link as LinkIcon, List, ListChecks, ListOrdered, Minus, Redo2, SquareCode, Strikethrough, Table, TextQuote, Undo2 } from 'lucide-react';
import type { User } from '../api';
import { Avatar, Button, PICKER_ACCEPT, Input, MenuItem, Popover, Spinner, cx, fileLabel, pastedFiles, renderMarkdownHtml, toastError, type FileUploader } from '../ui';
import { MARKED_OPTIONS, patchEscaping, roundTrip, schemaExtensions, tidyMarkdown } from '../richtext';
import { EmojiButton, loadEmoji, pickEmoji, searchEmoji, type Emoji, type EmojiData } from './emoji';

type Sugg = { kind: 'emoji'; items: Emoji[]; query: string; rect: DOMRect | null; pick: (item: Emoji) => void } | { kind: 'mention'; items: User[]; query: string; rect: DOMRect | null; pick: (item: User) => void };

/** What the editor's extensions need from the React component; read through a ref so the extensions are built once. */
type Bridge = {
  show: (s: Sugg | null) => void;
  key: (e: KeyboardEvent) => boolean;
  users: () => User[];
  submit: () => boolean;
  openLink: () => void;
  /** Upload `files` and put them into the text at `pos` (the caret when omitted). False when this editor takes no files. */
  files: (files: File[], pos?: number) => boolean;
};

let emojiData: EmojiData | null = null;
const emojiReady = () => loadEmoji().then((d) => (emojiData = d));

const handleOf = (u: User) => u.email.split('@')[0];

/** `:shortcode` and `@mention` autocomplete, plus the shortcuts the stock extensions do not bind. */
function behaviour(bridge: { current: Bridge }) {
  const render = (kind: Sugg['kind']) => () => {
    const push = (p: { items: any[]; query: string; clientRect?: (() => DOMRect | null) | null; command: (item: any) => void }) => bridge.current.show({ kind, items: p.items, query: p.query, rect: p.clientRect?.() ?? null, pick: p.command } as Sugg);
    return { onStart: push, onUpdate: push, onKeyDown: ({ event }: { event: KeyboardEvent }) => bridge.current.key(event), onExit: () => bridge.current.show(null) };
  };
  return Extension.create({
    name: 'tasklaneBehaviour',
    // Above the stock keymaps: ⌘/Ctrl+Enter submits instead of inserting a line break.
    priority: 1000,
    addKeyboardShortcuts() {
      return {
        'Mod-Enter': () => bridge.current.submit(),
        'Mod-k': () => {
          bridge.current.openLink();
          return true;
        },
        'Mod-Shift-x': () => this.editor.commands.toggleStrike(),
        'Mod-Shift-m': () => this.editor.commands.toggleCode(),
      };
    },
    addInputRules() {
      return [
        // Typing the closing colon of an exact shortcode (":tada:") converts it straight away.
        new InputRule({
          find: /(?:^|[\s(]):([a-z0-9_+-]{2,}):$/i,
          handler: ({ state, range, match }) => {
            const e = emojiData?.byShortcode.get(match[1].toLowerCase());
            if (!e) return null;
            state.tr.insertText(pickEmoji(e) + ' ', range.from + match[0].indexOf(':'), range.to);
          },
        }),
      ];
    },
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        Suggestion<Emoji, Emoji>({
          editor,
          pluginKey: new PluginKey('emojiSuggestion'),
          char: ':',
          allowedPrefixes: [' ', '('],
          // Start loading the emoji data at the first colon, so the closing-colon rule has it by the time it is typed.
          items: async ({ query }) => {
            const data = await emojiReady();
            return query.length < 2 ? [] : searchEmoji(data, query.toLowerCase(), 8);
          },
          command: ({ editor, range, props }) => editor.chain().focus().insertContentAt(range, { type: 'text', text: pickEmoji(props) + ' ' }).run(),
          render: render('emoji'),
        }),
        Suggestion<User, User>({
          editor,
          pluginKey: new PluginKey('mentionSuggestion'),
          char: '@',
          items: ({ query }) => {
            const q = query.toLowerCase();
            return bridge.current
              .users()
              .filter((u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().startsWith(q))
              .slice(0, 6);
          },
          // Mentions stay plain `@handle` text, exactly what the markdown source holds.
          command: ({ editor, range, props }) => editor.chain().focus().insertContentAt(range, { type: 'text', text: '@' + handleOf(props) + ' ' }).run(),
          render: render('mention'),
        }),
      ];
    },
  });
}

/**
 * A fingerprint of rendered markdown: every element that carries meaning, and the text with the inline formatting
 * that applies to it. Left out is what the editor is free to change: wrappers (paragraphs inside list items, list
 * containers, table sections), the nesting order of inline formatting, and where a run of equal formatting is split.
 */
export function fingerprint(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const skip = new Set(['P', 'UL', 'OL', 'THEAD', 'TBODY', 'DIV', 'SPAN', 'BODY', 'BR']);
  const inline: Record<string, string> = { EM: 'em', I: 'em', STRONG: 'strong', B: 'strong', DEL: 'del', S: 'del', STRIKE: 'del', MARK: 'mark', A: 'a', CODE: 'code' };
  const out: { marks?: string; text: string }[] = [];
  const walk = (n: Node, marks: string[]) => {
    if (n.nodeType === 3) {
      const key = [...new Set(marks)].sort().join(',');
      const last = out[out.length - 1];
      if (last && last.marks === key) last.text += n.textContent ?? '';
      else out.push({ marks: key, text: n.textContent ?? '' });
      return;
    }
    if (!(n instanceof Element)) return;
    let inner = marks;
    const mark = inline[n.tagName];
    if (mark && !(mark === 'code' && n.parentElement?.tagName === 'PRE')) {
      inner = [...marks, mark === 'a' ? 'a:' + n.getAttribute('href') : mark];
    } else if (!skip.has(n.tagName)) {
      let tag = n.tagName;
      if (tag === 'LI') tag += ':' + n.parentElement?.tagName;
      if (tag === 'IMG') tag += ':' + n.getAttribute('src');
      if (tag === 'INPUT') tag += ':' + (n as HTMLInputElement).checked;
      out.push({ text: '<' + tag + '>' });
    }
    n.childNodes.forEach((c) => walk(c, inner));
  };
  walk(doc.body, []);
  return out
    .map((c) => ({ ...c, text: c.text.replace(/\s+/g, ' ').trim() }))
    .filter((c) => c.text)
    .map((c) => (c.marks ? `{${c.marks}}` : '') + c.text)
    .join(' ');
}

const HTML_TAGS = new Set('a abbr b blockquote br code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre q s small span strike strong sub summary sup table tbody td tfoot th thead tr u ul'.split(' '));
/**
 * `<Placeholder>` and `List<T>` are not HTML: the renderer silently drops such tags, the rich editor shows them as
 * the text they are. Make them literal on both sides of the comparison so that this improvement is not a difference.
 */
const literalTags = (md: string) => md.replace(/<(?=\/?([A-Za-z][\w-]*))/g, (m, name: string) => (HTML_TAGS.has(name.toLowerCase()) ? m : '&lt;'));

/** True when opening `md` in the rich editor and saving it untouched would render the same as before. */
export function roundTripsCleanly(md: string): boolean {
  if (!md.trim()) return true;
  try {
    return fingerprint(renderMarkdownHtml(literalTags(md))) === fingerprint(renderMarkdownHtml(literalTags(roundTrip(md))));
  } catch {
    return false;
  }
}

const btn = 'inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded px-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-zinc-200';
const btnOn = 'bg-zinc-200 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100';
const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

function Toolbar({ editor, linkOpen, setLinkOpen, trailing, onFiles, uploading }: { editor: Editor; linkOpen: boolean; setLinkOpen: (o: boolean) => void; trailing?: ReactNode; onFiles?: (files: File[]) => void; uploading?: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  const B = ({ title, on, disabled, run, children }: { title: string; on?: boolean; disabled?: boolean; run: () => void; children: ReactNode }) => (
    // preventDefault on mousedown keeps focus and selection in the editor.
    <button type="button" title={title} aria-label={title} aria-pressed={on} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={run} className={cx(btn, on && btnOn)}>
      {children}
    </button>
  );
  const sep = <span className="mx-0.5 h-4 w-px shrink-0 bg-zinc-200 dark:bg-zinc-700" />;
  const i = 'size-3.5';
  const c = () => editor.chain().focus();
  const inTable = editor.isActive('table');
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-zinc-100 px-1.5 py-1 text-xs dark:border-zinc-800" role="toolbar" aria-label="Formatting">
      <Popover
        width={170}
        trigger={({ toggle }) => (
          <button type="button" title="Text style" aria-label="Text style" onMouseDown={(e) => e.preventDefault()} onClick={toggle} className={cx(btn, editor.isActive('heading') && btnOn)}>
            <Heading className={i} />
          </button>
        )}
      >
        {(close) => (
          <div className="p-1">
            <MenuItem onClick={() => (close(), c().setParagraph().run())}>
              <span className="text-sm">Normal text</span>
            </MenuItem>
            {([1, 2, 3] as const).map((level) => (
              <MenuItem key={level} onClick={() => (close(), c().setHeading({ level }).run())}>
                <span className={['text-lg font-semibold', 'text-base font-semibold', 'text-sm font-semibold'][level - 1]}>Heading {level}</span>
              </MenuItem>
            ))}
          </div>
        )}
      </Popover>
      {sep}
      <B title={`Bold (${MOD}B)`} on={editor.isActive('bold')} run={() => c().toggleBold().run()}><Bold className={i} /></B>
      <B title={`Italic (${MOD}I)`} on={editor.isActive('italic')} run={() => c().toggleItalic().run()}><Italic className={i} /></B>
      <B title={`Strikethrough (${MOD}Shift+X)`} on={editor.isActive('strike')} run={() => c().toggleStrike().run()}><Strikethrough className={i} /></B>
      <B title={`Highlight (${MOD}Shift+H)`} on={editor.isActive('highlight')} run={() => c().toggleHighlight().run()}><Highlighter className={i} /></B>
      {sep}
      <B title={`Bulleted list (${MOD}Shift+8)`} on={editor.isActive('bulletList')} run={() => c().toggleBulletList().run()}><List className={i} /></B>
      <B title={`Numbered list (${MOD}Shift+7)`} on={editor.isActive('orderedList')} run={() => c().toggleOrderedList().run()}><ListOrdered className={i} /></B>
      <B title={`Checklist (${MOD}Shift+9)`} on={editor.isActive('taskList')} run={() => c().toggleTaskList().run()}><ListChecks className={i} /></B>
      {sep}
      <LinkButton editor={editor} open={linkOpen} setOpen={setLinkOpen} />
      <B title={`Inline code (${MOD}Shift+M)`} on={editor.isActive('code')} run={() => c().toggleCode().run()}><Code className={i} /></B>
      <B title="Code block" on={editor.isActive('codeBlock')} run={() => c().toggleCodeBlock().run()}><SquareCode className={i} /></B>
      <B title="Quote" on={editor.isActive('blockquote')} run={() => c().toggleBlockquote().run()}><TextQuote className={i} /></B>
      <B title="Table" on={inTable} disabled={inTable} run={() => c().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run()}><Table className={i} /></B>
      <B title="Divider" run={() => c().setHorizontalRule().run()}><Minus className={i} /></B>
      <EmojiButton className="size-6" onPick={(e) => c().insertContent({ type: 'text', text: e }).run()} />
      {onFiles && (
        <>
          <B title="Image or PDF (or paste / drop a file)" disabled={uploading} run={() => picker.current?.click()}>
            {uploading ? <Spinner className="size-3" /> : <ImageIcon className={i} />}
          </B>
          <input
            ref={picker}
            type="file"
            accept={PICKER_ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              onFiles(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
        </>
      )}
      {sep}
      <B title={`Undo (${MOD}Z)`} disabled={!editor.can().undo()} run={() => c().undo().run()}><Undo2 className={i} /></B>
      <B title={`Redo (${MOD}Shift+Z)`} disabled={!editor.can().redo()} run={() => c().redo().run()}><Redo2 className={i} /></B>
      {trailing && <span className="ml-auto flex items-center pl-1">{trailing}</span>}
      {inTable && (
        <div className="flex w-full flex-wrap items-center gap-0.5 pt-1 text-[11px]">
          <span className="px-1 text-zinc-400">Table</span>
          <B title="Insert a row below" run={() => c().addRowAfter().run()}>+ Row</B>
          <B title="Insert a column to the right" run={() => c().addColumnAfter().run()}>+ Column</B>
          <B title="Delete this row" run={() => c().deleteRow().run()}>− Row</B>
          <B title="Delete this column" run={() => c().deleteColumn().run()}>− Column</B>
          <B title="Delete the table" run={() => c().deleteTable().run()}>Delete table</B>
        </div>
      )}
    </div>
  );
}

function LinkButton({ editor, open, setOpen }: { editor: Editor; open: boolean; setOpen: (o: boolean) => void }) {
  const [url, setUrl] = useState('');
  const active = editor.isActive('link');
  useEffect(() => {
    if (open) setUrl(editor.getAttributes('link').href ?? '');
  }, [open, editor]);
  const apply = () => {
    let href = url.trim();
    setOpen(false);
    if (!href) return void editor.chain().focus().extendMarkRange('link').unsetLink().run();
    if (!/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) href = 'https://' + href;
    if (editor.state.selection.empty && !active) {
      editor.chain().focus().insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
  };
  return (
    <Popover
      width={300}
      open={open}
      onOpenChange={setOpen}
      trigger={({ toggle }) => (
        <button type="button" title={`Link (${MOD}K)`} aria-label="Link" aria-pressed={active} onMouseDown={(e) => e.preventDefault()} onClick={toggle} className={cx(btn, active && btnOn)}>
          <LinkIcon className="size-3.5" />
        </button>
      )}
    >
      <form
        className="flex items-center gap-1.5 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          apply();
        }}
      >
        <Input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" className="h-7 flex-1 text-xs" />
        <Button size="sm" variant="primary" type="submit">
          {active ? 'Update' : 'Link'}
        </Button>
        {active && (
          <Button size="sm" variant="ghost" type="button" onClick={() => (setOpen(false), editor.chain().focus().extendMarkRange('link').unsetLink().run())}>
            Remove
          </Button>
        )}
      </form>
    </Popover>
  );
}

function SuggestionPopup({ sugg, hi, setHi }: { sugg: Sugg; hi: number; setHi: (i: number) => void }) {
  if (!sugg.items.length || !sugg.rect) return null;
  const width = sugg.kind === 'emoji' ? 288 : 256;
  const r = sugg.rect;
  const below = r.bottom + 8 + 300 < window.innerHeight;
  const style: React.CSSProperties = { position: 'fixed', width, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), ...(below ? { top: r.bottom + 4 } : { bottom: window.innerHeight - r.top + 4 }) };
  const row = (i: number) => cx('flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm', i === hi && 'bg-zinc-100 dark:bg-zinc-800');
  return createPortal(
    // The `fixed` class (not only the inline position) is what tells the peek panel this portal belongs to it.
    <div style={style} className="fixed z-[100] rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
      {sugg.kind === 'emoji'
        ? sugg.items.map((m, i) => (
            <button type="button" key={m.u} onMouseDown={(e) => (e.preventDefault(), sugg.pick(m))} onMouseEnter={() => setHi(i)} className={row(i)}>
              <span className="w-6 text-center text-lg leading-none">{m.u}</span>
              <span className="truncate font-mono text-xs">:{m.sc[0] ?? m.label.replace(/\s+/g, '_')}:</span>
              <span className="ml-auto truncate text-[11px] capitalize text-zinc-400">{m.label}</span>
            </button>
          ))
        : sugg.items.map((u, i) => (
            <button type="button" key={u.id} onMouseDown={(e) => (e.preventDefault(), sugg.pick(u))} onMouseEnter={() => setHi(i)} className={row(i)}>
              <Avatar user={u} size={18} />
              <span className="truncate">{u.name}</span>
              <span className="ml-auto text-xs text-zinc-400">@{handleOf(u)}</span>
            </button>
          ))}
    </div>,
    document.body,
  );
}

export type RichEditorProps = {
  value: string;
  onChange: (v: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  minRows?: number;
  autoFocus?: boolean;
  /** People offered after typing `@`. */
  mentionUsers?: User[];
  /** Skip the round-trip check (the user chose rich text for content it will reformat). */
  force?: boolean;
  /** Called instead of mounting when the editor would change how `value` renders. */
  onUnsafe?: () => void;
  /** Shown at the right end of the toolbar (the switch to markdown). */
  trailing?: ReactNode;
  /** With it the editor takes files: an image button, pasted screenshots, files dropped on the text. */
  uploadFile?: FileUploader;
  /** Receives "insert these files at the caret", for drops that land beside the text. */
  fileSink?: { current: ((files: File[]) => void) | null };
};

/** WYSIWYG editor over a markdown string: `value` in, markdown out through `onChange`. */
export default function RichEditor(props: RichEditorProps) {
  const [safe] = useState(() => props.force || roundTripsCleanly(props.value));
  useEffect(() => {
    if (!safe) props.onUnsafe?.();
  }, [safe]); // eslint-disable-line react-hooks/exhaustive-deps
  return safe ? <Surface {...props} /> : null;
}

function Surface({ value, onChange, onSubmit, placeholder, minRows = 6, autoFocus, mentionUsers, trailing, uploadFile, fileSink }: RichEditorProps) {
  const [sugg, setSugg] = useState<Sugg | null>(null);
  const [hi, setHi] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
  const [uploading, setUploading] = useState(0);
  const live = useRef<Editor | null>(null);
  /** Upload one file after the other; each lands in the text as soon as it is stored. */
  const insertFiles = async (files: File[], pos?: number) => {
    if (!uploadFile) return;
    setUploading((n) => n + files.length);
    for (const f of files) {
      try {
        const up = await uploadFile(f);
        const ed = live.current;
        // Closed (saved or cancelled) while the upload ran: the file is stored, there is no text left to put it in.
        if (!ed || ed.isDestroyed) continue;
        const label = fileLabel(up.name);
        const content = [up.image ? { type: 'image', attrs: { src: up.url, alt: label } } : { type: 'text', text: label, marks: [{ type: 'link', attrs: { href: up.url } }] }, { type: 'text', text: ' ' }];
        if (pos == null) ed.chain().focus().insertContent(content).run();
        else ed.chain().focus().insertContentAt(Math.min(pos, ed.state.doc.content.size), content).run();
        // The first file goes where it was dropped; the next ones follow it at the caret.
        pos = undefined;
      } catch (e) {
        toastError(e);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  /** The markdown this editor last reported; a `value` that differs came from outside (reset, Claude draft). */
  const emitted = useRef(value);
  const bridge = useRef<Bridge>(null as unknown as Bridge);
  bridge.current = {
    show: (s) => {
      setSugg(s);
      if (!s || s.query !== sugg?.query) setHi(0);
    },
    key: (e) => {
      if (!sugg || !sugg.items.length) return false;
      const n = sugg.items.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return setHi((h) => (e.key === 'ArrowDown' ? (h + 1) % n : (h - 1 + n) % n)), true;
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') return (sugg.pick as (x: unknown) => void)(sugg.items[Math.min(hi, n - 1)]), true;
      if (e.key === 'Escape') return e.stopPropagation(), setSugg(null), true;
      return false;
    },
    users: () => mentionUsers ?? [],
    submit: () => {
      if (!onSubmit) return false;
      onSubmit();
      return true;
    },
    openLink: () => setLinkOpen(true),
    files: (files, pos) => {
      if (!uploadFile || !files.length) return false;
      void insertFiles(files, pos);
      return true;
    },
  };
  const change = useRef(onChange);
  change.current = onChange;

  const extensions = useMemo(() => [...schemaExtensions(), Markdown.configure({ markedOptions: MARKED_OPTIONS }), Placeholder.configure({ placeholder: placeholder ?? '' }), behaviour(bridge)], []); // eslint-disable-line react-hooks/exhaustive-deps
  const editor = useEditor({
    extensions,
    content: value,
    contentType: 'markdown',
    autofocus: autoFocus ? 'end' : false,
    // The toolbar shows which formatting is on at the caret. That changes without the text changing (clicking a
    // button with nothing selected, moving the caret), so the component has to re-render on every transaction.
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: { class: 'prose-tl tl-rich', style: `min-height:${minRows * 24 + 16}px` },
      // Returning true also stops the browser from opening the file.
      handleDrop: (view, event) => bridge.current.files(Array.from(event.dataTransfer?.files ?? []), view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos),
      handlePaste: (_view, event) => bridge.current.files(pastedFiles(event.clipboardData)),
    },
    onCreate: ({ editor }) => {
      patchEscaping(editor.markdown!);
    },
    onUpdate: ({ editor }) => {
      const md = tidyMarkdown(editor.getMarkdown());
      emitted.current = md;
      change.current(md);
    },
  });

  useEffect(() => {
    if (!editor || value === emitted.current) return;
    emitted.current = value;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
  }, [editor, value]);

  live.current = editor;
  useEffect(() => {
    if (!fileSink) return;
    const fn = (files: File[]) => void bridge.current.files(files);
    fileSink.current = fn;
    return () => {
      if (fileSink.current === fn) fileSink.current = null;
    };
  }, [fileSink]);

  if (!editor) return null;
  return (
    <>
      <Toolbar editor={editor} linkOpen={linkOpen} setLinkOpen={setLinkOpen} trailing={trailing} onFiles={uploadFile ? (files) => void insertFiles(files) : undefined} uploading={uploading > 0} />
      <EditorContent editor={editor} />
      {sugg && <SuggestionPopup sugg={sugg} hi={hi} setHi={setHi} />}
    </>
  );
}
