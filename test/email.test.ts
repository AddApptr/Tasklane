import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Fake mail relay: records every POST /send.
const sent: { key: string | undefined; body: any }[] = [];
const mailer = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    sent.push({ key: req.headers['x-api-key'] as string | undefined, body: JSON.parse(data || '{}') });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'sent', message_id: 'm1' }));
  });
});
await new Promise<void>((r) => mailer.listen(0, '127.0.0.1', r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-email-test-'));
process.env.TASKLANE_DATA_DIR = dir;
process.env.LOG_LEVEL = 'silent';
process.env.MAILER_URL = `http://127.0.0.1:${(mailer.address() as any).port}`;
process.env.MAILER_API_KEY = 'test-key';
process.env.TASKLANE_EMAIL_USERS = 'member@acme.test';
const { buildApp } = await import('../server/index.ts');
const app = await buildApp();

let ownerCookie = '';
let memberCookie = '';
let guestCookie = '';
async function call(method: string, url: string, body?: any, cookie = ownerCookie) {
  const res = await app.inject({ method: method as any, url, payload: body, headers: cookie ? { cookie } : {} });
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null, res };
}
const cookieOf = (res: any) => String(res.headers['set-cookie']).split(';')[0];
const settle = () => new Promise((r) => setTimeout(r, 100));

before(async () => {
  ownerCookie = cookieOf((await call('POST', '/api/auth/setup', { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' }, '')).res);
  for (const [email, name, role] of [['member@acme.test', 'Mia Member', 'member'], ['guest@acme.test', 'Gus Guest', 'member']]) {
    const inv = await call('POST', '/api/invites', { email, role });
    const acc = await call('POST', `/api/invites/accept/${inv.json.url.split('/invite/')[1]}`, { name, password: 'password123' }, '');
    if (email.startsWith('member')) memberCookie = cookieOf(acc.res);
    else guestCookie = cookieOf(acc.res);
  }
  await call('POST', '/api/projects', { name: 'Core', key: 'core' });
});
after(() => mailer.close());

test('email prefs: allowlisted user gets defaults, others are gated', async () => {
  const m = await call('GET', '/api/me/email-prefs', undefined, memberCookie);
  assert.equal(m.json.available, true);
  assert.equal(m.json.configured, true);
  assert.deepEqual(m.json.prefs, { enabled: true, kinds: { assigned: true, mention: true, comment: true, state: true, updated: true, weekly: true } });

  const o = await call('GET', '/api/me/email-prefs');
  assert.equal(o.json.available, false);
  assert.equal((await call('PUT', '/api/me/email-prefs', { enabled: true, kinds: {} })).status, 403);
  assert.equal((await call('POST', '/api/me/email-prefs/test', {})).status, 403);
});

test('assignment emails the allowlisted assignee only, honoring opt-out', async () => {
  const users = (await call('GET', '/api/users')).json;
  const member = users.find((u: any) => u.email === 'member@acme.test');
  const guest = users.find((u: any) => u.email === 'guest@acme.test');
  assert.ok('avatar_url' in member);

  sent.length = 0;
  await call('POST', '/api/projects/CORE/issues', { title: 'Fix bidder timeout', assignee_ids: [member.id, guest.id] });
  await settle();
  assert.equal(sent.length, 1, 'only the allowlisted user is emailed');
  assert.equal(sent[0].key, 'test-key');
  assert.deepEqual(sent[0].body.to, ['member@acme.test']);
  assert.match(sent[0].body.subject, /^\[CORE-1\] Assigned: Fix bidder timeout$/);
  assert.match(sent[0].body.html, /\/issue\/CORE-1/);

  // Opt out of assignments: no more email for that kind; comments still arrive.
  const put = await call('PUT', '/api/me/email-prefs', { enabled: true, kinds: { assigned: false, mention: true, comment: true, state: true } }, memberCookie);
  assert.equal(put.status, 200);
  sent.length = 0;
  await call('POST', '/api/projects/CORE/issues', { title: 'Second', assignee_ids: [member.id] });
  await call('POST', '/api/issues/CORE-1/comments', { body: 'Looking into it' });
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.subject, /New comment/);

  // Master switch off: nothing.
  await call('PUT', '/api/me/email-prefs', { enabled: false, kinds: { assigned: true, mention: true, comment: true, state: true } }, memberCookie);
  sent.length = 0;
  await call('POST', '/api/issues/CORE-1/comments', { body: 'Another one' });
  await settle();
  assert.equal(sent.length, 0);
});

test('field edits email watchers like Jira, with readable diffs and one email per save', async () => {
  await call('PUT', '/api/me/email-prefs', { enabled: true, kinds: { assigned: true, mention: true, comment: true, state: true, updated: true } }, memberCookie);

  // Member is assignee (watcher) of CORE-1: priority + due date in one save -> one "Updated" email listing both.
  sent.length = 0;
  await call('PATCH', '/api/issues/CORE-1', { priority: 'urgent', due_date: '2026-12-01' });
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.subject, /^\[CORE-1\] Updated: Fix bidder timeout$/);
  assert.match(sent[0].body.text, /Priority: none → urgent/);
  assert.match(sent[0].body.text, /Due date: none → 2026-12-01/);

  // Status + another field in one save -> a single "Status changed" email that mentions the extra change.
  const proj = (await call('GET', '/api/projects/CORE')).json;
  const done = proj.states.find((s: any) => s.category === 'completed');
  sent.length = 0;
  await call('PATCH', '/api/issues/CORE-1', { state_id: done.id, title: 'Fix bidder timeout (v2)' });
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.subject, /Status changed/);
  // The status and the other edits of the same save: one line each, the new value in bold in the HTML.
  assert.match(sent[0].body.text, /Owner changed the status\nStatus: Backlog → Done\nTitle: Fix bidder timeout → Fix bidder timeout \(v2\)/);
  assert.match(sent[0].body.html, /Backlog &rarr; <\/span><strong[^>]*>Done<\/strong>/);

  // Position-only moves (drag-reorder) stay quiet.
  sent.length = 0;
  await call('PATCH', '/api/issues/CORE-1', { position: 5 });
  await settle();
  assert.equal(sent.length, 0);

  // Opting out of "updated" silences field edits but not the rest.
  await call('PUT', '/api/me/email-prefs', { enabled: true, kinds: { assigned: true, mention: true, comment: true, state: true, updated: false } }, memberCookie);
  sent.length = 0;
  await call('PATCH', '/api/issues/CORE-1', { priority: 'low' });
  await settle();
  assert.equal(sent.length, 0);
  await call('PUT', '/api/me/email-prefs', { enabled: true, kinds: { assigned: true, mention: true, comment: true, state: true, updated: true } }, memberCookie);
});

test('the reporter is a participant even when someone else files the issue', async () => {
  const users = (await call('GET', '/api/users')).json;
  const member = users.find((u: any) => u.email === 'member@acme.test');
  // Reporter differs from the creator on Jira imports, project moves and intake; the API itself always uses the caller.
  const { createIssue } = await import('../server/services/issues.ts');
  const projectId = (await call('GET', '/api/projects/CORE')).json.id;
  const row = createIssue(null, projectId, { title: 'Reported for Mia', reporter_id: member.id }, { silent: true });
  sent.length = 0;
  await call('PATCH', `/api/issues/CORE-${row.number}`, { priority: 'high' });
  await settle();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.to, ['member@acme.test']);
});

test('test email goes to the caller', async () => {
  sent.length = 0;
  const r = await call('POST', '/api/me/email-prefs/test', {}, memberCookie);
  assert.equal(r.status, 200);
  assert.deepEqual(sent[0].body.to, ['member@acme.test']);
});
