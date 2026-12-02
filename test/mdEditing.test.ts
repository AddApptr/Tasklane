import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIGHLIGHT_RE, TABLE_TEMPLATE, continueList, indentList, insertBlock, insertLink, toggleBlock, toggleCodeBlock, toggleTask, toggleWrap, type Sel } from '../web/src/mdEditing.ts';

/** "a [b] c" → value "a b c" with "b" selected; "|" alone marks a caret. */
const sel = (marked: string): Sel => {
  const caret = marked.indexOf('|');
  if (caret !== -1) return { value: marked.replace('|', ''), start: caret, end: caret };
  const start = marked.indexOf('[');
  const end = marked.indexOf(']') - 1;
  return { value: marked.replace('[', '').replace(']', ''), start, end };
};
const show = (s: Sel | null): string | null => {
  if (!s) return null;
  if (s.start === s.end) return s.value.slice(0, s.start) + '|' + s.value.slice(s.start);
  return s.value.slice(0, s.start) + '[' + s.value.slice(s.start, s.end) + ']' + s.value.slice(s.end);
};

test('toggleWrap wraps, unwraps and inserts a placeholder', () => {
  assert.equal(show(toggleWrap(sel('make [this] bold'), '**')), 'make **[this]** bold');
  assert.equal(show(toggleWrap(sel('make **[this]** bold'), '**')), 'make [this] bold');
  assert.equal(show(toggleWrap(sel('make [**this**] bold'), '**')), 'make [this] bold');
  assert.equal(show(toggleWrap(sel('a |'), '==')), 'a ==[text]==');
  assert.equal(show(toggleWrap(sel('a **|**'), '**')), 'a |');
});

test('toggleWrap keeps whitespace outside the marks and wraps line by line', () => {
  assert.equal(show(toggleWrap(sel('a[ word ]b'), '**')), 'a **[word]** b');
  assert.equal(toggleWrap(sel('[one\n\n  two]'), '_').value, '_one_\n\n  _two_');
});

test('toggleBlock adds, switches and removes list markers', () => {
  assert.equal(toggleBlock(sel('[one\ntwo]'), 'bullet').value, '- one\n- two');
  assert.equal(toggleBlock(sel('[- one\n- two]'), 'ordered').value, '1. one\n2. two');
  assert.equal(toggleBlock(sel('[1. one\n2. two]'), 'ordered').value, 'one\ntwo');
  assert.equal(toggleBlock(sel('[- one\n\n- two]'), 'task').value, '- [ ] one\n\n- [ ] two');
  assert.equal(toggleBlock({ value: '  - [x] done', start: 2, end: 12 }, 'bullet').value, '  - done');
  assert.equal(show(toggleBlock(sel('he|llo'), 'h2')), '## he|llo');
  assert.equal(show(toggleBlock(sel('## he|llo'), null)), 'he|llo');
  assert.equal(show(toggleBlock(sel('|'), 'bullet')), '- |');
});

test('toggleCodeBlock fences on its own lines and unfences', () => {
  assert.equal(show(toggleCodeBlock(sel('run [npm test] now'))), 'run \n```\n[npm test]\n```\n now');
  assert.equal(show(toggleCodeBlock(sel('|'))), '```\n|\n```');
  assert.equal(toggleCodeBlock(sel('[```\na\nb\n```]')).value, 'a\nb');
});

test('insertLink selects the part that is still missing', () => {
  assert.equal(show(insertLink(sel('see [docs]'))), 'see [docs]([https://])');
  assert.equal(show(insertLink(sel('see |'))), 'see [[link text]](https://)');
  assert.equal(show(insertLink(sel('[https://x.io/a]'))), '[[link text]](https://x.io/a)');
  assert.equal(show(insertLink(sel('see [docs] here'), 'https://x.io')), 'see [docs](https://x.io)| here');
});

test('insertBlock pads with blank lines', () => {
  assert.equal(insertBlock(sel('a|b'), '---').value, 'a\n\n---\n\nb');
  assert.equal(insertBlock(sel('|'), '---').value, '---');
  const t = insertBlock(sel('intro\n|'), TABLE_TEMPLATE, 2, 8);
  assert.equal(t.value, 'intro\n\n' + TABLE_TEMPLATE);
  assert.equal(t.value.slice(t.start, t.end), 'Column 1');
});

test('continueList continues items and ends the list on an empty one', () => {
  assert.equal(show(continueList(sel('- one|'))), '- one\n- |');
  assert.equal(show(continueList(sel('  9. nine|'))), '  9. nine\n  10. |');
  assert.equal(show(continueList(sel('- [x] done|'))), '- [x] done\n- [ ] |');
  assert.equal(show(continueList(sel('> quote|'))), '> quote\n> |');
  assert.equal(show(continueList(sel('- a| b'))), '- a\n- | b');
  assert.equal(show(continueList(sel('- one\n- |\nafter'))), '- one\n|\nafter');
  assert.equal(continueList(sel('plain|')), null);
  assert.equal(continueList(sel('|- one')), null);
  assert.equal(continueList(sel('- [one]')), null);
});

test('indentList nests list items only', () => {
  assert.equal(show(indentList(sel('- a\n- b|'), false)), '- a\n  - b|');
  assert.equal(show(indentList(sel('- a\n  - b|'), true)), '- a\n- b|');
  assert.equal(indentList(sel('1. a\n[2. b\n3. c]'), false)!.value, '1. a\n   2. b\n   3. c');
  assert.equal(show(indentList(sel('- a|'), true)), '- a|');
  assert.equal(indentList(sel('plain|'), false), null);
});

test('highlight syntax ignores comparisons in prose', () => {
  assert.equal(HIGHLIGHT_RE.exec('==hot fix== rest')?.[1], 'hot fix');
  assert.equal(HIGHLIGHT_RE.exec('== b and c == d'), null);
  assert.equal(HIGHLIGHT_RE.exec('===='), null);
});

test('toggleTask ticks the nth checklist item and nothing else', () => {
  const md = '- [ ] one\n  - [x] two\n\n```\n- [ ] in code\n```\n1. [ ] three\n> - [ ] quoted\n- [link] not a task';
  assert.equal(toggleTask(md, 0, true), md.replace('- [ ] one', '- [x] one'));
  assert.equal(toggleTask(md, 1, false), md.replace('- [x] two', '- [ ] two'));
  assert.equal(toggleTask(md, 2, true), md.replace('1. [ ] three', '1. [x] three'));
  assert.equal(toggleTask(md, 3, true), md.replace('> - [ ] quoted', '> - [x] quoted'));
  assert.equal(toggleTask(md, 4, true), null);
  assert.equal(toggleTask(md, 0, true, 5), null);
  assert.equal(toggleTask(md, 0, true, 4), md.replace('- [ ] one', '- [x] one'));
});
