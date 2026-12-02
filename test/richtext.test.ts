import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeText, isAutolink, roundTrip, tidyMarkdown } from '../web/src/richtext.ts';

/** Opening `md` in the rich editor and saving it untouched gives back exactly `md`. */
const keeps = (md: string) => assert.equal(roundTrip(md), md);

test('common markdown survives the rich editor unchanged', () => {
  keeps('## Goal\n\nMake it **fast** and *safe*, run `npm test` ~~old~~ ==hot==');
  keeps('- one\n  - two\n- three');
  keeps('1. one\n2. two\n   1. nested\n3. three');
  keeps('- [ ] todo\n- [x] done');
  keeps('> quote\n\n---\n\n[docs](https://x.io) CORE-12 @chris 🚀');
  keeps('```ts\nconst a = 1 < 2;\n\n\n\nx_y*z\n```');
  keeps('line one  \nline two');
  keeps('![shot](/api/attachments/3)');
});

test('text is escaped only where it would otherwise change meaning', () => {
  keeps('snake_case_name, a < b && c > d, R&D, [WIP] and x == y');
  keeps('\\# not a heading\n\n1\\. not a list\n\n\\[ ] not a checkbox');
  keeps('literal \\*stars\\* and \\_underscores\\_ and \\`ticks\\`');
  assert.equal(escapeText('a_b _c d_ 2*3'), 'a_b \\_c d\\_ 2\\*3');
  assert.equal(escapeText('<div> &amp; a<b ==x=='), '&lt;div> &amp;amp; a&lt;b \\==x==');
  assert.equal(escapeText('======'), '======');
  assert.equal(escapeText('[a](b) [WIP]'), '\\[a](b) [WIP]');
});

test('bare links stay bare, with the address untouched', () => {
  keeps('see https://example.com/a_b_c and https://x.io/q?a=1&b=2 here');
  keeps('mail jane.doe@example.com or visit www.example.com today');
  keeps('https://example.com/I\\_--x'.replace('\\', ''));
  assert.equal(roundTrip('[https://x.io/a](https://x.io/a)'), 'https://x.io/a');
  assert.equal(roundTrip('ends with a dot https://x.io/a.'), 'ends with a dot https://x.io/a.');
  assert.ok(isAutolink('www.x.io', 'http://www.x.io'));
  assert.ok(!isAutolink('docs', 'https://x.io'));
});

// Each of these was a way the stock Tiptap markdown extensions changed or lost content.
test('regressions in the stock markdown handling', () => {
  // "Dr." was read as an ordered-list marker and dropped.
  keeps('Dr. E. bietet Schulungen an');
  // Inline formatting inside ordered lists.
  keeps('1. **Bundle breakdown.** Rows are `DSP × bundle`\n2. second');
  // An indented fence (any code block inside a list item) was deleted.
  assert.equal(roundTrip('* feedback:\n\n    ```\n    Good morning!\n\n    **x**\n    ```\n\n* next'), '- feedback:\n  ```\n  Good morning!\n  \n  **x**\n  ```\n- next');
  // A line break inside a list item continued at column 0.
  keeps('- item one  \n  continued\n  - nested  \n    more');
  keeps('1. a  \n   b');
  // Code containing a fence needs a longer fence.
  keeps('````md\n```js\nx\n```\n````');
});

test('round trip is stable: a second pass changes nothing', () => {
  for (const md of ['* star\n* list\n\ntext _em_ <br> &copy; <Foo> ~~x~~', '| A | B |\n| --- | --- |\n| 1 | a \\| b |', 'a\n\n\n\n\nb\n\n- x\n\n- y']) {
    const once = roundTrip(md);
    assert.equal(roundTrip(once), once);
  }
});

test('tidyMarkdown drops empty-paragraph markers and extra blank lines outside code', () => {
  assert.equal(tidyMarkdown('a\n\n&nbsp;\n\n&nbsp;\n\nb\n\n\n'), 'a\n\nb');
  assert.equal(tidyMarkdown('```\nx\n\n\n\ny\n&nbsp;\n```\n\n\n\nz'), '```\nx\n\n\n\ny\n&nbsp;\n```\n\nz');
  assert.equal(tidyMarkdown(''), '');
});
