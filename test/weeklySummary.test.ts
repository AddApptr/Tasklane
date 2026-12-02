import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TASKLANE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-weekly-'));
process.env.TASKLANE_BASE_URL = 'https://tl.test';
const { insert, id, run } = await import('../server/db.ts');
const { createIssue, updateIssue, addComment, seedProject, requireIssue } = await import('../server/services/issues.ts');
const { collectWeeklySummary, renderWeeklySummary, lastWeek, isEmpty, headline, weeklySubject } = await import('../server/services/weeklySummary.ts');

const user = (name: string, email: string) => insert('users', { id: id(), email, name, role: 'member', created_at: '2026-01-01T00:00:00.000Z' }) as any;
const ana = user('Ana López', 'ana.lopez@x.test');
const bo = user('Bo Berg', 'bo@x.test');
const pid = id();
insert('projects', { id: pid, key: 'CORE', name: 'Core', created_at: '2026-01-01T00:00:00.000Z' });
seedProject(pid);
const { all } = await import('../server/db.ts');
const states = Object.fromEntries(all<{ id: string; name: string }>('SELECT id, name FROM states WHERE project_id = ?', [pid]).map((s) => [s.name, s.id]));

// Wednesday 2026-11-18: the summary covers Monday 9 to Sunday 15 November.
const window = lastWeek(new Date('2026-11-18T09:00:00Z'));
/** Everything written so far is moved into the window (or anywhere else), as if it had happened then. */
const stamp = (at: string) => {
  run(`UPDATE activities SET created_at = ? WHERE created_at > '2026-11-17'`, [at]);
  run(`UPDATE comments SET created_at = ? WHERE created_at > '2026-11-17'`, [at]);
  run(`UPDATE issues SET completed_at = ? WHERE completed_at > '2026-11-17'`, [at]);
};

test('lastWeek is the Monday-to-Monday week before the given day', () => {
  assert.deepEqual(window, { from: '2026-11-09T00:00:00.000Z', to: '2026-11-16T00:00:00.000Z' });
  assert.deepEqual(lastWeek(new Date('2026-11-16T00:00:00Z')), window);
  assert.equal(lastWeek(new Date('2026-11-15T23:59:00Z')).to, '2026-11-09T00:00:00.000Z');
});

test('a week without activity is empty', () => {
  const s = collectWeeklySummary(ana.id, window)!;
  assert.ok(isEmpty(s));
});

test('counts finished points, touched issues, moves, comments and mentions for one person', () => {
  const a = createIssue(ana, pid, { title: 'Ship <it>', estimate: 5, assignee_ids: [ana.id] });
  const b = createIssue(ana, pid, { title: 'Half way', estimate: 3, assignee_ids: [ana.id] });
  const c = createIssue(bo, pid, { title: "Bo's own", estimate: 8, assignee_ids: [bo.id] });
  updateIssue(ana, requireIssue(a.id), { state_id: states['In Progress'] });
  updateIssue(ana, requireIssue(a.id), { state_id: states['Done'] });
  updateIssue(ana, requireIssue(b.id), { state_id: states['In Progress'] });
  updateIssue(bo, requireIssue(c.id), { state_id: states['Done'] });
  addComment(ana, requireIssue(b.id), 'Started on this');
  addComment(bo, requireIssue(c.id), 'Can you take a look @ana.lopez? **Thanks**');
  addComment(bo, requireIssue(c.id), 'Not for @ana.lopezz');
  stamp('2026-11-12T10:00:00.000Z');

  const s = collectWeeklySummary(ana.id, window)!;
  assert.equal(s.points, 5);
  assert.deepEqual(s.completed.map((i) => i.key), ['CORE-1']);
  assert.equal(s.workedOn, 2);
  assert.equal(s.comments, 1);
  assert.equal(s.created, 2);
  assert.deepEqual(s.moved.map((m) => [m.key, m.to]), [['CORE-1', 'Done'], ['CORE-2', 'In Progress']]);
  assert.deepEqual(s.mentions, [{ key: 'CORE-3', title: "Bo's own", by: 'Bo Berg', snippet: 'Can you take a look @ana.lopez? Thanks' }]);
  assert.deepEqual(s.open, { count: 1, points: 3 });
  assert.deepEqual(s.previous, { points: 0, completed: 0, workedOn: 0, comments: 0 });
  assert.match(headline(s), /^Nice work, Ana! You finished 1 ticket worth 5 story points\.$/);
  assert.match(weeklySubject(s), /1 ticket finished, 5 story points/);

  // The week after, the same numbers are the "week before".
  const next = collectWeeklySummary(ana.id, lastWeek(new Date('2026-11-25T09:00:00Z')))!;
  assert.deepEqual(next.previous, { points: 5, completed: 1, workedOn: 2, comments: 1 });
  assert.equal(next.points, 0);
});

test('layout: tiles, lists, escaping; emoji without inline images, cid pictures with', () => {
  const s = collectWeeklySummary(ana.id, window)!;
  delete process.env.TASKLANE_EMAIL_INLINE_IMAGES;
  const plain = renderWeeklySummary(s);
  assert.equal(plain.images?.length, 0);
  for (const html of [plain.content, plain.html]) {
    assert.ok(html.includes('story points achieved') && html.includes('ticket finished') && html.includes('tickets worked on'));
    assert.ok(html.includes('Ship &lt;it&gt;') && !html.includes('Ship <it>'));
    assert.ok(html.includes('https://tl.test/issue/CORE-1'));
    assert.ok(html.includes('🏆') && !html.includes('cid:'));
    // CORE-1 is finished, so "Moved forward" only lists CORE-2.
    assert.equal(html.split('issue/CORE-1').length, 2);
    assert.ok(html.includes('You were mentioned') && html.includes('Bo Berg'));
  }
  assert.ok(plain.text.includes('- CORE-1 Ship <it> (5 SP)') && plain.text.includes('- CORE-2 Half way: Backlog → In Progress'));

  process.env.TASKLANE_EMAIL_INLINE_IMAGES = 'true';
  const rich = renderWeeklySummary(s);
  assert.deepEqual(rich.images!.map((i) => i.cid).sort(), ['tasklane-chat', 'tasklane-confetti', 'tasklane-done', 'tasklane-mention', 'tasklane-moved', 'tasklane-rocket', 'tasklane-trophy']);
  for (const i of rich.images!) assert.ok(rich.content.includes(`cid:${i.cid}`) && i.content.length > 1000);
  assert.match(rich.content, /<table[^>]*background="cid:tasklane-confetti"/);
  delete process.env.TASKLANE_EMAIL_INLINE_IMAGES;
});
