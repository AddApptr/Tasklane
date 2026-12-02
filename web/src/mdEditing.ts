/**
 * Pure text transforms behind the markdown toolbar: each takes the textarea's value and selection and returns the
 * new value and selection (or null when it does not apply). No DOM here, so they run under `node --test`.
 */
export type Sel = { value: string; start: number; end: number };
export type BlockKind = 'bullet' | 'ordered' | 'task' | 'quote' | 'h1' | 'h2' | 'h3';

const BLOCK_RE = /^(\s*)(#{1,6} |> ?|[-*+] \[[ xX]\] |[-*+] |\d+[.)] )?/;

function kindOf(marker: string | undefined): BlockKind | 'other' | null {
  if (!marker) return null;
  if (/^[-*+] \[/.test(marker)) return 'task';
  if (/^[-*+] /.test(marker)) return 'bullet';
  if (/^\d/.test(marker)) return 'ordered';
  if (marker.startsWith('>')) return 'quote';
  if (marker === '# ') return 'h1';
  if (marker === '## ') return 'h2';
  if (marker === '### ') return 'h3';
  return 'other';
}

function markerFor(kind: BlockKind, n: number): string {
  switch (kind) {
    case 'bullet':
      return '- ';
    case 'ordered':
      return `${n}. `;
    case 'task':
      return '- [ ] ';
    case 'quote':
      return '> ';
    case 'h1':
      return '# ';
    case 'h2':
      return '## ';
    case 'h3':
      return '### ';
  }
}

/** Start of the line containing `pos`, and the end of the line containing `end`. */
function lineSpan(value: string, start: number, end: number): [number, number] {
  const from = value.lastIndexOf('\n', start - 1) + 1;
  const nl = value.indexOf('\n', end);
  return [from, nl === -1 ? value.length : nl];
}

/** Toggle an inline mark (`**`, `_`, `~~`, `==`, `` ` ``) around the selection; an empty selection gets a placeholder. */
export function toggleWrap(s: Sel, before: string, after = before, placeholder = 'text'): Sel {
  const { value } = s;
  let { start, end } = s;
  if (start === end) {
    // Caret between an empty pair: remove it again (pressing the shortcut twice is a no-op).
    if (value.slice(start - before.length, start) === before && value.slice(end, end + after.length) === after) {
      return { value: value.slice(0, start - before.length) + value.slice(end + after.length), start: start - before.length, end: start - before.length };
    }
    const next = value.slice(0, start) + before + placeholder + after + value.slice(end);
    return { value: next, start: start + before.length, end: start + before.length + placeholder.length };
  }
  // Keep surrounding whitespace outside the marks, `**word **` does not render.
  while (start < end && /\s/.test(value[start])) start++;
  while (end > start && /\s/.test(value[end - 1])) end--;
  if (start === end) return s;
  const inner = value.slice(start, end);
  // Marks just outside the selection → unwrap.
  if (value.slice(start - before.length, start) === before && value.slice(end, end + after.length) === after) {
    return { value: value.slice(0, start - before.length) + inner + value.slice(end + after.length), start: start - before.length, end: end - before.length };
  }
  // Marks inside the selection → unwrap.
  if (inner.length >= before.length + after.length && inner.startsWith(before) && inner.endsWith(after) && !inner.includes('\n')) {
    const bare = inner.slice(before.length, inner.length - after.length);
    return { value: value.slice(0, start) + bare + value.slice(end), start, end: start + bare.length };
  }
  // Inline marks do not span lines: wrap each non-blank line on its own.
  const wrapped = inner
    .split('\n')
    .map((line) => {
      const m = /^(\s*)(.*?)(\s*)$/.exec(line)!;
      return m[2] ? m[1] + before + m[2] + after + m[3] : line;
    })
    .join('\n');
  const next = value.slice(0, start) + wrapped + value.slice(end);
  if (!inner.includes('\n')) return { value: next, start: start + before.length, end: end + before.length };
  return { value: next, start, end: start + wrapped.length };
}

/** Toggle a block marker (list, checklist, quote, heading) on every line the selection touches; `null` strips any marker. */
export function toggleBlock(s: Sel, kind: BlockKind | null): Sel {
  const { value, start, end } = s;
  const [from, to] = lineSpan(value, start, end);
  const lines = value.slice(from, to).split('\n');
  const filled = lines.filter((l) => l.trim());
  const allSame = kind !== null && filled.length > 0 && filled.every((l) => kindOf(BLOCK_RE.exec(l)![2]) === kind);
  let n = 0;
  let firstDelta = 0;
  const out = lines.map((line, i) => {
    if (!line.trim() && lines.length > 1) return line;
    const m = BLOCK_RE.exec(line)!;
    const rest = line.slice(m[0].length);
    const marker = allSame || kind === null ? '' : markerFor(kind, ++n);
    const next = m[1] + marker + rest;
    if (i === 0) firstDelta = next.length - line.length;
    return next;
  });
  const block = out.join('\n');
  const next = value.slice(0, from) + block + value.slice(to);
  if (start === end) {
    const caret = Math.max(from, Math.min(start + firstDelta, from + out[0].length));
    return { value: next, start: caret, end: caret };
  }
  return { value: next, start: from, end: from + block.length };
}

/** Fence the selection as a code block (or insert an empty one); a fenced selection is unfenced. */
export function toggleCodeBlock(s: Sel): Sel {
  const { value, start, end } = s;
  const inner = value.slice(start, end);
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(inner);
  if (fenced) {
    return { value: value.slice(0, start) + fenced[1] + value.slice(end), start, end: start + fenced[1].length };
  }
  const pre = start > 0 && value[start - 1] !== '\n' ? '\n' : '';
  const post = end < value.length && value[end] !== '\n' ? '\n' : '';
  const body = inner.replace(/\n$/, '');
  const text = `${pre}\`\`\`\n${body}\n\`\`\`${post}`;
  const bodyStart = start + pre.length + 4;
  return { value: value.slice(0, start) + text + value.slice(end), start: bodyStart, end: bodyStart + body.length };
}

const URL_RE = /^(https?:\/\/|mailto:)\S+$/i;
export const isUrl = (t: string) => URL_RE.test(t.trim());

/** Turn the selection into a link. With `url` (pasted over a selection) the link is complete; otherwise the part still missing is selected. */
export function insertLink(s: Sel, url?: string): Sel {
  const { value, start, end } = s;
  const text = value.slice(start, end);
  const put = (label: string, href: string, select: 'label' | 'href' | 'after'): Sel => {
    const md = `[${label}](${href})`;
    const next = value.slice(0, start) + md + value.slice(end);
    if (select === 'label') return { value: next, start: start + 1, end: start + 1 + label.length };
    if (select === 'href') return { value: next, start: start + label.length + 3, end: start + label.length + 3 + href.length };
    return { value: next, start: start + md.length, end: start + md.length };
  };
  if (url) return put(text || url, url, 'after');
  if (!text) return put('link text', 'https://', 'label');
  if (isUrl(text)) return put('link text', text.trim(), 'label');
  return put(text, 'https://', 'href');
}

/** Insert a block (table, divider) on its own lines at the caret; `selectFrom`/`selectLen` pick what ends up selected. */
export function insertBlock(s: Sel, block: string, selectFrom = block.length, selectLen = 0): Sel {
  const { value, start, end } = s;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const pre = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const post = !after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const at = start + pre.length + selectFrom;
  return { value: before + pre + block + post + after, start: at, end: at + selectLen };
}

export const TABLE_TEMPLATE = '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |';

const ITEM_RE = /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) |> )(.*)$/;

/** Enter inside a list, checklist or quote continues it; Enter on an empty item ends it. Null = let the browser handle it. */
export function continueList(s: Sel): Sel | null {
  const { value, start, end } = s;
  if (start !== end) return null;
  const [from, to] = lineSpan(value, start, start);
  const m = ITEM_RE.exec(value.slice(from, to));
  if (!m) return null;
  const [, indent, marker, num, delim, content] = m;
  if (start < from + indent.length + marker.length) return null;
  if (!content.trim()) {
    // Empty item: drop the marker and leave the list.
    return { value: value.slice(0, from) + value.slice(to), start: from, end: from };
  }
  const nextMarker = num ? `${Number(num) + 1}${delim} ` : /^[-*+] \[/.test(marker) ? `${marker[0]} [ ] ` : marker;
  const insert = '\n' + indent + nextMarker;
  return { value: value.slice(0, start) + insert + value.slice(start), start: start + insert.length, end: start + insert.length };
}

/** Tab / Shift+Tab nests or un-nests list items. Null on non-list lines, so Tab still moves focus there. */
export function indentList(s: Sel, outdent: boolean): Sel | null {
  const { value, start, end } = s;
  const [from, to] = lineSpan(value, start, end);
  const lines = value.slice(from, to).split('\n');
  if (!lines.some((l) => ITEM_RE.test(l) && !/^\s*>/.test(l))) return null;
  let firstDelta = 0;
  const out = lines.map((line, i) => {
    const m = ITEM_RE.exec(line);
    if (!m || m[2].startsWith('>')) return line;
    // Markdown nests under the parent's content column: 2 for "- ", 3 for "1. ".
    const step = m[3] ? m[3].length + 2 : 2;
    const next = outdent ? line.slice(Math.min(step, m[1].length)) : ' '.repeat(step) + line;
    if (i === 0) firstDelta = next.length - line.length;
    return next;
  });
  const block = out.join('\n');
  if (block === value.slice(from, to)) return s;
  const next = value.slice(0, from) + block + value.slice(to);
  if (start === end) {
    const caret = Math.max(from, start + firstDelta);
    return { value: next, start: caret, end: caret };
  }
  return { value: next, start: from, end: from + block.length };
}

/** `==text==` → highlight. The inner text must not start or end with a space, so `a == b` in prose is left alone. */
export const HIGHLIGHT_RE = /^==(?=[^\s=])([^\n]*?[^\s=])==(?!=)/;

const TASK_RE = /^((?:\s*>)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s)/;

/** Positions of the state character (` ` or `x`) of every checklist item, in document order; code fences are skipped. */
function taskMarks(md: string): number[] {
  const at: number[] = [];
  let fence: string | null = null;
  let pos = 0;
  for (const line of md.split('\n')) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f && (!fence || f[1].startsWith(fence))) fence = fence ? null : f[1];
    else if (!fence) {
      const m = TASK_RE.exec(line);
      if (m) at.push(pos + m[1].length);
    }
    pos += line.length + 1;
  }
  return at;
}

/**
 * Tick or untick the `index`-th checklist item. `expected` is how many checkboxes the rendered text shows; when the
 * source does not have the same number the two cannot be matched up and null is returned.
 */
export function toggleTask(md: string, index: number, checked: boolean, expected?: number): string | null {
  const at = taskMarks(md);
  if (index < 0 || index >= at.length || (expected !== undefined && expected !== at.length)) return null;
  return md.slice(0, at[index]) + (checked ? 'x' : ' ') + md.slice(at[index] + 1);
}
