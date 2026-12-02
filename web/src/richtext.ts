/**
 * The rich-text (WYSIWYG) editor's document model and its markdown round trip. Issues and comments stay stored as
 * markdown; this file decides which markdown the editor understands and what it writes back. No React and no DOM
 * access at module level, so the round trip runs under `node --test`.
 */
import type { AnyExtension, JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import CodeBlock from '@tiptap/extension-code-block';
import { ListItem, OrderedList, TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { MarkdownManager } from '@tiptap/markdown';

/** Same options as the read-only renderer in ui.tsx: GFM, single newlines are line breaks. */
export const MARKED_OPTIONS = { gfm: true, breaks: true } as const;

/** True when a link's text is just its address, the way GFM autolinks a bare URL, `www.` host or email address. */
export function isAutolink(text: string, href: string): boolean {
  if (/[\s<>]/.test(text)) return false;
  if (text === href) return /^https?:\/\//i.test(href);
  if (/^www\./i.test(text)) return href === 'http://' + text || href === 'https://' + text;
  return href === 'mailto:' + text && /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(text);
}

/** A link whose text is its own address is written back the way it was typed, not as `[url](url)`. */
const TasklaneLink = Link.extend({
  // Marks are rendered once with a placeholder to find their opening and closing syntax; `meta.markText` is the real text.
  renderMarkdown: (node: JSONContent, h: { renderChildren: (n: JSONContent) => string }, ctx?: { meta?: { markText?: string } }) => {
    const href: string = node.attrs?.href ?? '';
    const title: string = node.attrs?.title ?? '';
    const text = h.renderChildren(node);
    const raw = ctx?.meta?.markText ?? '';
    if (!title && isAutolink(raw, href)) {
      // Bare unless something in the address would end the autolink early or read as markdown.
      return raw === href && /[*`~\\()]|[.,;:!?'"]$/.test(href) ? `<${text}>` : text;
    }
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});

/**
 * The stock ordered list brings its own markdown tokenizer, which also takes "Dr. E. bietet…" for a list item
 * ("Dr." read as a marker) and drops the "Dr.". Without it, ordered lists come from marked's own list token.
 */
const TasklaneOrderedList = OrderedList.extend({
  markdownTokenizer: null as never,
  // Items go through the list item's own parser, exactly as bullet lists do.
  parseMarkdown: ((token: { type: string; ordered?: boolean; start?: number | string; items?: unknown[] }, helpers: { parseChildren: (tokens: unknown[]) => JSONContent[] }) => {
    if (token.type !== 'list' || !token.ordered) return [];
    const start = Number(token.start) || 1;
    return { type: 'orderedList', ...(start !== 1 ? { attrs: { start } } : {}), content: token.items ? helpers.parseChildren(token.items) : [] };
  }) as never,
});

/**
 * Stock code blocks ignore a fence that is indented (every code block inside a list item), which silently deletes
 * the block. Take every code token, and fence with more backticks than the code itself contains.
 */
const TasklaneCodeBlock = CodeBlock.extend({
  parseMarkdown: ((token: { lang?: string; text?: string }, helpers: { createNode: (type: string, attrs: unknown, content: unknown[]) => JSONContent; createTextNode: (text: string) => JSONContent }) =>
    helpers.createNode('codeBlock', { language: token.lang || null }, token.text ? [helpers.createTextNode(token.text)] : [])) as never,
  renderMarkdown: (node: JSONContent, h: { renderChildren: (n: JSONContent[]) => string }) => {
    const code = node.content ? h.renderChildren(node.content) : '';
    const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((r) => r.length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}${node.attrs?.language || ''}\n${code}\n${fence}`;
  },
});

/**
 * A line break inside a list item is written as a new line at column 0. That still parses as the same item only as
 * long as the line does not itself look like a list item, heading or quote; indent it under the item's text instead.
 */
function indentContinuation(item: string): string {
  const marker = /^\s*(?:[-*+]|\d+[.)])\s/.exec(item);
  if (!marker) return item;
  const pad = ' '.repeat(marker[0].length);
  return item
    .split('\n')
    .map((line, i) => (i > 0 && line && !/^\s/.test(line) ? pad + line : line))
    .join('\n');
}
type ItemRenderer = (this: { parent?: (...args: unknown[]) => string }, ...args: unknown[]) => string;
const renderItem: ItemRenderer = function (...args) {
  return indentContinuation(this.parent?.(...args) ?? '');
};
const TasklaneListItem = ListItem.extend({ renderMarkdown: renderItem as never });
const TasklaneTaskItem = TaskItem.extend({ renderMarkdown: renderItem as never });

/** Schema extensions: everything the markdown renderer shows, and nothing markdown cannot store (no underline). */
export function schemaExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({ underline: false, link: false, orderedList: false, codeBlock: false, listItem: false }),
    TasklaneCodeBlock,
    TasklaneListItem,
    TasklaneOrderedList,
    TasklaneLink.configure({ openOnClick: false, autolink: true, defaultProtocol: 'https' }),
    Image.configure({ inline: true }),
    Highlight,
    TaskList,
    TasklaneTaskItem.configure({ nested: true, HTMLAttributes: { class: 'py-1' } }),
    TableKit.configure({ table: { resizable: false } }),
  ];
}

/**
 * Escape only what would change meaning when the text is parsed again. The library default backslash-escapes every
 * `_ * [ ] ~` and entity-encodes every `< > &`, which turns `snake_case` into `snake\_case` and `a < b` into
 * `a &lt; b` in text that Claude, the API and email read as plain markdown.
 */
export function escapeText(text: string, startsBlock = false): string {
  let out = text
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
    .replace(/&(?=#?\w+;)/g, '&amp;')
    .replace(/<(?=[A-Za-z/!?])/g, '&lt;')
    .replace(/[`*]/g, '\\$&')
    // An underscore inside a word is never emphasis in GFM.
    .replace(/_/g, (m, i: number, s: string) => (/[\p{L}\p{N}]/u.test(s[i - 1] ?? '') && /[\p{L}\p{N}]/u.test(s[i + 1] ?? '') ? m : '\\_'))
    .replace(/~{2,}/g, (m) => m.replace(/~/g, '\\~'))
    .replace(/==(?=[^\s=][^=\n]*==)/g, '\\==')
    .replace(/\[(?=[^\]\n]*\](?:\(|\[|:))/g, '\\[');
  // Text that only looks like a heading, quote, list item or checkbox at the start of a paragraph.
  if (startsBlock) out = out.replace(/^(#{1,6}\s|>|[-+]\s|\d+[.)]\s|\[[ xX]\]\s)/, (m) => (/^\d/.test(m) ? m.replace(/[.)]/, '\\$&') : '\\' + m));
  return out;
}

/** Drop the `&nbsp;` lines the serializer writes for empty paragraphs and collapse runs of blank lines (not inside code fences). */
export function tidyMarkdown(md: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  let blank = 0;
  for (const line of md.split('\n')) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f && (!fence || f[1].startsWith(fence))) fence = fence ? null : f[1];
    else if (!fence) {
      if (!line.trim() || /^\s*(&nbsp;| )\s*$/.test(line)) {
        if (++blank === 1 && out.length) out.push('');
        continue;
      }
    }
    blank = 0;
    out.push(line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.join('\n');
}

type Patchable = { codeTypes?: Set<string>; encodeTextForMarkdown?: (text: string, node: JSONContent, parent?: JSONContent) => string };

/** Swap the manager's text escaping for `escapeText`. A no-op if the library's internals moved (default escaping stays). */
export function patchEscaping(manager: MarkdownManager): MarkdownManager {
  const m = manager as unknown as Patchable;
  if (typeof m.encodeTextForMarkdown !== 'function' || !(m.codeTypes instanceof Set)) return manager;
  const isCode = (t?: string) => !!t && m.codeTypes!.has(t);
  m.encodeTextForMarkdown = (text, node, parent) => {
    if (isCode(parent?.type) || (node.marks ?? []).some((k) => isCode(typeof k === 'string' ? k : k.type))) return text;
    // The text of an autolink is its address; escaping it would change where the link goes.
    if ((node.marks ?? []).some((k) => typeof k !== 'string' && k.type === 'link' && isAutolink(text, k.attrs?.href ?? ''))) return text;
    return escapeText(text, parent?.type === 'paragraph' && parent.content?.[0] === node);
  };
  return manager;
}

let shared: MarkdownManager | null = null;
/** A markdown manager without an editor, for converting text outside one (round-trip checks, tests). */
export function markdownManager(): MarkdownManager {
  shared ??= patchEscaping(new MarkdownManager({ extensions: schemaExtensions(), markedOptions: MARKED_OPTIONS }));
  return shared;
}

/** What the editor would write back for `md` if it were opened and saved without typing anything. */
export function roundTrip(md: string): string {
  const m = markdownManager();
  return tidyMarkdown(m.serialize(m.parse(md)));
}
