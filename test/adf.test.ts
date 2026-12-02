import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToMarkdown, type AdfNode } from '../server/services/adf.ts';

const doc = (...content: AdfNode[]): AdfNode => ({ type: 'doc', content });
const p = (...content: AdfNode[]): AdfNode => ({ type: 'paragraph', content });
const t = (text: string, ...marks: string[]): AdfNode => ({ type: 'text', text, marks: marks.map((type) => ({ type })) });

test('paragraphs, headings and marks', () => {
  const md = adfToMarkdown(
    doc(
      { type: 'heading', attrs: { level: 2 }, content: [t('Goal')] },
      p(t('Make it '), t('fast', 'strong'), t(' and '), t('safe', 'em'), t(', run '), t('npm test', 'code'), t(' '), t('old', 'strike')),
      p({ type: 'text', text: 'docs', marks: [{ type: 'link', attrs: { href: 'https://x.io' } }] }),
    ),
  );
  assert.equal(md, '## Goal\n\nMake it **fast** and *safe*, run `npm test` ~~old~~\n\n[docs](https://x.io)');
});

test('nested lists and task lists', () => {
  const li = (...content: AdfNode[]): AdfNode => ({ type: 'listItem', content });
  const md = adfToMarkdown(
    doc(
      { type: 'bulletList', content: [li(p(t('one')), { type: 'orderedList', content: [li(p(t('a'))), li(p(t('b')))] }), li(p(t('two')))] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [t('shipped')] }, { type: 'taskItem', attrs: { state: 'TODO' }, content: [t('tests')] }] },
    ),
  );
  assert.equal(md, '- one\n  1. a\n  2. b\n- two\n\n- [x] shipped\n- [ ] tests');
});

test('code blocks, quotes, mentions, cards, tables', () => {
  const cell = (s: string): AdfNode => ({ type: 'tableCell', content: [p(t(s))] });
  const md = adfToMarkdown(
    doc(
      { type: 'codeBlock', attrs: { language: 'sql' }, content: [{ type: 'text', text: 'SELECT 1;' }] },
      { type: 'panel', attrs: { panelType: 'info' }, content: [p(t('heads up'))] },
      p({ type: 'mention', attrs: { id: 'x', text: '@Marco' } }, t(' see '), { type: 'inlineCard', attrs: { url: 'https://j.io/1' } }, { type: 'hardBreak' }, t('bye')),
      { type: 'rule' },
      { type: 'table', content: [{ type: 'tableRow', content: [cell('k'), cell('v')] }, { type: 'tableRow', content: [cell('a|b'), cell('1')] }] },
      { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm' } }] },
    ),
  );
  assert.equal(
    md,
    '```sql\nSELECT 1;\n```\n\n> heads up\n\n@Marco see https://j.io/1  \nbye\n\n---\n\n| k | v |\n| --- | --- |\n| a\\|b | 1 |\n\n[attachment]',
  );
});

test('empty and string input', () => {
  assert.equal(adfToMarkdown(null), '');
  assert.equal(adfToMarkdown('plain'), 'plain');
});
