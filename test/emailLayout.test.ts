import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TASKLANE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-email-'));
const { render } = await import('../server/services/email.ts');

test('email layout: the action on its own line, each change on a line with the new value in bold', () => {
  const b = render({
    heading: 'CORE-1: Title',
    message: 'fallback',
    detail: { action: 'Ana changed the status', lines: [{ label: 'Status', from: 'In Progress', value: 'Done' }, { label: 'Description', value: 'edited' }] },
    link: 'https://x.test/issue/CORE-1',
  });
  for (const html of [b.content, b.html]) {
    assert.match(html, /<p[^>]*>Ana changed the status<\/p>/);
    assert.match(html, /Status<\/td>.*In Progress &rarr; <\/span><strong[^>]*>Done<\/strong>/);
    assert.match(html, /Description<\/td>.*<strong[^>]*>edited<\/strong>/);
    assert.ok(!html.includes('fallback'));
  }
  assert.ok(b.text.includes('Ana changed the status\nStatus: In Progress → Done\nDescription: edited'));
});

test('email layout: comments are quoted and escaped; events without detail fall back to the message', () => {
  const c = render({ heading: 'h', message: 'm', detail: { action: 'Ana commented', quote: '<b>hi</b>\nsecond line' } });
  assert.ok(c.content.includes('&lt;b&gt;hi&lt;/b&gt;\nsecond line'));
  assert.ok(c.text.includes('Ana commented\n\n<b>hi</b>'));
  const plain = render({ heading: 'h', message: 'just a message' });
  assert.ok(plain.content.includes('just a message') && plain.text.includes('just a message'));
});

test('a description edit lists the removed and added lines', async () => {
  const { textDiff, render } = await import('../server/services/email.ts');
  const before = 'Intro\n\nStep one\nStep two\nOutro';
  const after = 'Intro\nStep one\nStep 2 <b>\nNew step\nOutro\n';
  const d = textDiff('Description changes', before, after)!;
  assert.deepEqual(d.lines, [{ op: '-', text: 'Step two' }, { op: '+', text: 'Step 2 <b>' }, { op: '+', text: 'New step' }]);
  assert.equal(d.more, 0);
  // Blank lines and trailing spaces are not a change.
  assert.equal(textDiff('x', 'a\n\nb  \n', 'a\nb'), null);
  // Long edits are capped and say how much was left out.
  const long = textDiff('x', '', Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'))!;
  assert.equal(long.lines.length, 14);
  assert.equal(long.more, 26);

  const b = render({ heading: 'CORE-1: T', message: 'm', detail: { action: 'Ana updated this issue', lines: [{ label: 'Description', value: 'edited' }], diff: d } });
  for (const html of [b.html, b.content]) {
    assert.match(html, /Description changes/);
    assert.match(html, /line-through[^>]*>Step two</);
    assert.ok(html.includes('Step 2 &lt;b&gt;'));
  }
  assert.ok(b.text.includes('Description changes:\n- Step two\n+ Step 2 <b>\n+ New step'));
});
