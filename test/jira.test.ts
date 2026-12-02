import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-jira-test-'));
process.env.TASKLANE_DATA_DIR = dir;
process.env.LOG_LEVEL = 'silent';
const { buildApp } = await import('../server/index.ts');
const { all, get, id, insert, now } = await import('../server/db.ts');
const { runJiraImport } = await import('../server/services/jira.ts');
const app = await buildApp();

const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const alice = { accountId: 'acc-alice', displayName: 'Alice', emailAddress: 'alice@acme.test' };
const bob = { accountId: 'acc-bob', displayName: 'Bob', emailAddress: 'bob@acme.test' };

// A tiny fake Jira: two issues whose fields the tests mutate between imports.
const issues: any[] = [
  {
    key: 'CORE-1',
    fields: {
      summary: 'First', description: adf('one'), issuetype: { name: 'Task' }, status: { name: 'To Do' }, priority: { name: 'Medium' },
      assignee: alice, reporter: alice, labels: ['api'], components: [], created: '2026-11-01T10:00:00.000+0000', updated: '2026-11-01T10:00:00.000+0000',
      issuelinks: [], comment: { total: 1, comments: [{ author: alice, body: adf('hello'), created: '2026-11-01T11:00:00.000+0000', updated: '2026-11-01T11:00:00.000+0000' }] },
    },
  },
  {
    key: 'CORE-2',
    fields: {
      summary: 'Second', description: null, issuetype: { name: 'Task' }, status: { name: 'To Do' }, priority: { name: 'Low' },
      assignee: null, reporter: alice, labels: [], components: [], created: '2026-11-01T12:00:00.000+0000', updated: '2026-11-01T12:00:00.000+0000',
      issuelinks: [], comment: { total: 0, comments: [] },
    },
  },
];

globalThis.fetch = (async (url: string) => {
  const p = new URL(url).pathname;
  const body = (x: any) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
  if (p === '/rest/api/3/field') return body([]);
  if (p === '/rest/api/3/project/CORE') return body({ name: 'Core', lead: alice, issueTypes: [{ name: 'Task', hierarchyLevel: 0 }] });
  if (p === '/rest/api/3/project/CORE/statuses')
    return body([{ statuses: [{ name: 'To Do', statusCategory: { key: 'new' } }, { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, { name: 'Done', statusCategory: { key: 'done' } }] }]);
  if (p === '/rest/api/3/search/jql') return body({ issues: structuredClone(issues), isLast: true });
  return new Response('not found', { status: 404 });
}) as any;

let owner: any;
async function importJira(updateExisting: boolean) {
  const jobId = id();
  insert('import_jobs', { id: jobId, source: 'jira:test CORE', status: 'queued', created_by: owner.id, created_at: now() });
  await runJiraImport(jobId, { site: 'acme', email: 'x@acme.test', apiToken: 't', projectKeys: ['CORE'], updateExisting, createdBy: owner });
  const job = get<{ status: string; log: string }>('SELECT status, log FROM import_jobs WHERE id = ?', [jobId])!;
  assert.equal(job.status, 'succeeded', job.log);
  return job.log;
}
const issue = (key: string) =>
  get<any>(
    `SELECT i.*, s.name state, (SELECT group_concat(u.email) FROM issue_assignees a JOIN users u ON u.id = a.user_id WHERE a.issue_id = i.id) assignees,
            (SELECT group_concat(l.name) FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE il.issue_id = i.id) labels
       FROM issues i JOIN states s ON s.id = i.state_id WHERE i.external_key = ?`,
    [key],
  );
const commentsOf = (issueId: string) => all<{ body: string }>('SELECT body FROM comments WHERE issue_id = ? ORDER BY created_at', [issueId]).map((c) => c.body);

before(async () => {
  const res = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' } });
  assert.equal(res.statusCode, 200);
  owner = get('SELECT * FROM users WHERE email = ?', ['owner@acme.test']);
  await importJira(false);
});

test('plain re-import leaves changed issues alone', async () => {
  issues[0].fields = { ...issues[0].fields, summary: 'First (renamed)', updated: '2026-11-06T09:00:00.000+0000' };
  await importJira(false);
  assert.equal(issue('CORE-1').title, 'First');
});

test('--update refreshes issues changed in Jira, adds new comments without duplicating old ones', async () => {
  const f = issues[0].fields;
  issues[0].fields = {
    ...f, status: { name: 'Done' }, assignee: bob, labels: ['backend'], priority: { name: 'High' }, description: adf('one, edited'),
    comment: { total: 2, comments: [...f.comment.comments, { author: bob, body: adf('shipped'), created: '2026-11-06T08:00:00.000+0000', updated: '2026-11-06T08:00:00.000+0000' }] },
  };
  issues.push({ key: 'CORE-3', fields: { ...issues[1].fields, summary: 'Third', created: '2026-11-07T10:00:00.000+0000', updated: '2026-11-07T10:00:00.000+0000' } });

  const log = await importJira(true);
  assert.match(log, /updated 1 changed issues \(CORE-1\)/);
  const one = issue('CORE-1');
  assert.equal(one.title, 'First (renamed)');
  assert.equal(one.state, 'Done');
  assert.equal(one.priority, 'high');
  assert.equal(one.assignees, 'bob@acme.test');
  assert.equal(one.labels, 'backend');
  assert.equal(one.description, 'one, edited');
  assert.equal(one.updated_at, '2026-11-06T09:00:00.000Z');
  assert.ok(one.completed_at);
  assert.deepEqual(commentsOf(one.id), ['hello', 'shipped']);
  assert.equal(issue('CORE-2').title, 'Second');
  assert.equal(issue('CORE-3').title, 'Third');

  // Running it again changes nothing and duplicates nothing.
  assert.match(await importJira(true), /updated 0 changed issues/);
  assert.deepEqual(commentsOf(one.id), ['hello', 'shipped']);
});

test('--update keeps issues edited in Tasklane after their last Jira change', async () => {
  const two = issue('CORE-2');
  const res = await app.inject({
    method: 'PATCH', url: `/api/issues/${two.id}`, payload: { title: 'Second (edited in Tasklane)' },
    headers: { cookie: String((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'owner@acme.test', password: 'password123' } })).headers['set-cookie']).split(';')[0] },
  });
  assert.equal(res.statusCode, 200, res.body);
  issues[1].fields = { ...issues[1].fields, summary: 'Second (Jira)', updated: '2026-11-08T10:00:00.000+0000' };
  const log = await importJira(true);
  assert.match(log, /left 1 alone because they were edited in Tasklane/);
  assert.equal(issue('CORE-2').title, 'Second (edited in Tasklane)');
});
