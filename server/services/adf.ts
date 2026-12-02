/** Convert Atlassian Document Format (Jira Cloud rich text) to GitHub-flavoured markdown. */

export interface AdfNode {
  type: string;
  text?: string;
  content?: AdfNode[];
  attrs?: Record<string, any>;
  marks?: { type: string; attrs?: Record<string, any> }[];
}

export function adfToMarkdown(doc: AdfNode | string | null | undefined): string {
  if (!doc) return '';
  if (typeof doc === 'string') return doc;
  return block(doc, '').replace(/\n{3,}/g, '\n\n').trim();
}

const children = (n: AdfNode) => n.content ?? [];

function inline(nodes: AdfNode[]): string {
  return nodes.map(inlineNode).join('');
}

function inlineNode(n: AdfNode): string {
  switch (n.type) {
    case 'text':
      return applyMarks(n.text ?? '', n.marks ?? []);
    case 'hardBreak':
      return '  \n';
    case 'mention':
      return `@${String(n.attrs?.text ?? n.attrs?.displayName ?? 'someone').replace(/^@/, '')}`;
    case 'emoji':
      return n.attrs?.text ?? n.attrs?.shortName ?? '';
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return n.attrs?.url ?? '';
    case 'date':
      return n.attrs?.timestamp ? new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10) : '';
    case 'status':
      return `\`${n.attrs?.text ?? ''}\``;
    case 'media':
    case 'mediaInline':
      return '[attachment]';
    default:
      return n.content ? inline(n.content) : (n.text ?? '');
  }
}

function applyMarks(text: string, marks: NonNullable<AdfNode['marks']>): string {
  let out = text;
  const has = (t: string) => marks.some((m) => m.type === t);
  if (has('code')) out = '`' + out + '`';
  if (has('strike')) out = `~~${out}~~`;
  if (has('em')) out = `*${out}*`;
  if (has('strong')) out = `**${out}**`;
  const link = marks.find((m) => m.type === 'link');
  if (link?.attrs?.href) out = `[${out}](${link.attrs.href})`;
  return out;
}

/** Render a block-level node; `indent` prefixes continuation lines inside lists. */
function block(n: AdfNode, indent: string): string {
  switch (n.type) {
    case 'doc':
      return blocks(children(n), indent);
    case 'paragraph':
      return inline(children(n)) + '\n\n';
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, n.attrs?.level ?? 1)))} ${inline(children(n))}\n\n`;
    case 'bulletList':
      return list(n, indent, () => '- ') + '\n';
    case 'orderedList': {
      const start = Number(n.attrs?.order ?? 1);
      return list(n, indent, (i) => `${start + i}. `) + '\n';
    }
    case 'taskList':
      return list(n, indent, (_, item) => (item.attrs?.state === 'DONE' ? '- [x] ' : '- [ ] ')) + '\n';
    case 'decisionList':
      return list(n, indent, () => '- ') + '\n';
    case 'codeBlock': {
      const lang = n.attrs?.language ?? '';
      const code = children(n).map((c) => c.text ?? '').join('');
      return '```' + lang + '\n' + code + '\n```\n\n';
    }
    case 'blockquote':
    case 'panel': {
      const inner = blocks(children(n), '').trim();
      return inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') + '\n\n';
    }
    case 'rule':
      return '---\n\n';
    case 'table':
      return table(n) + '\n';
    case 'mediaSingle':
    case 'mediaGroup':
      return children(n).map(() => '[attachment]').join(' ') + '\n\n';
    case 'expand':
    case 'nestedExpand': {
      const title = n.attrs?.title ? `**${n.attrs.title}**\n\n` : '';
      return title + blocks(children(n), indent);
    }
    default:
      if (n.content) return blocks(children(n), indent);
      return inlineNode(n);
  }
}

function blocks(nodes: AdfNode[], indent: string): string {
  return nodes.map((c) => block(c, indent)).join('');
}

function list(n: AdfNode, indent: string, bullet: (i: number, item: AdfNode) => string): string {
  return children(n)
    .map((item, i) => {
      const marker = bullet(i, item);
      const pad = indent + ' '.repeat(marker.length);
      // taskItem holds inline content directly; listItem holds blocks. Nested blocks render
      // unindented and every continuation line is then shifted under the marker.
      const body =
        item.type === 'taskItem' || item.type === 'decisionItem'
          ? inline(children(item))
          : children(item)
              .map((c) => (c.type === 'paragraph' ? inline(children(c)) + '\n' : block(c, '').replace(/\n+$/, '\n')))
              .join('')
              .trim();
      const lines = body.split('\n');
      return indent + marker + lines[0] + lines.slice(1).map((l) => '\n' + (l ? pad + l : '')).join('') + '\n';
    })
    .join('');
}

function table(n: AdfNode): string {
  const rows = children(n).map((row) =>
    children(row).map((cell) => blocks(children(cell), '').trim().replace(/\n+/g, '<br>').replace(/\|/g, '\\|')),
  );
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')];
  const [head, ...rest] = rows.map(pad);
  return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rest.map((r) => `| ${r.join(' | ')} |`)].join('\n') + '\n';
}
