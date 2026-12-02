import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-test-'));
process.env.TASKLANE_DATA_DIR = dir;
process.env.LOG_LEVEL = 'silent';
const { buildApp } = await import('../server/index.ts');
const app = await buildApp();

let ownerCookie = '';
let memberCookie = '';
let guestCookie = '';

async function call(method: string, url: string, body?: any, cookie = ownerCookie) {
  const res = await app.inject({ method: method as any, url, payload: body, headers: cookie ? { cookie } : {} });
  const json = res.body ? JSON.parse(res.body) : null;
  return { status: res.statusCode, json, res };
}
const cookieOf = (res: any) => String(res.headers['set-cookie']).split(';')[0];

before(async () => {
  const setup = await call('POST', '/api/auth/setup', { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' }, '');
  assert.equal(setup.status, 200);
  ownerCookie = cookieOf(setup.res);
});

test('setup cannot run twice', async () => {
  const r = await call('POST', '/api/auth/setup', { name: 'X', email: 'x@acme.test', password: 'password123' }, '');
  assert.equal(r.status, 409);
});

test('invites, roles and project permissions', async () => {
  const inv = await call('POST', '/api/invites', { email: 'member@acme.test', role: 'member' });
  const token = inv.json.url.split('/invite/')[1];
  const acc = await call('POST', `/api/invites/accept/${token}`, { name: 'Mia Member', password: 'password123' }, '');
  assert.equal(acc.status, 200);
  memberCookie = cookieOf(acc.res);

  const ginv = await call('POST', '/api/invites', { email: 'guest@acme.test', role: 'guest' });
  const gacc = await call('POST', `/api/invites/accept/${ginv.json.url.split('/invite/')[1]}`, { name: 'Gus Guest', password: 'password123' }, '');
  guestCookie = cookieOf(gacc.res);

  const p = await call('POST', '/api/projects', { name: 'Core', key: 'core' });
  assert.equal(p.status, 200);
  assert.equal(p.json.key, 'CORE');

  // Member sees the public project; guest does not.
  assert.equal((await call('GET', '/api/projects', undefined, memberCookie)).json.length, 1);
  assert.equal((await call('GET', '/api/projects', undefined, guestCookie)).json.length, 0);
  assert.equal((await call('GET', '/api/projects/CORE', undefined, guestCookie)).status, 404);
  assert.equal((await call('POST', '/api/projects', { name: 'G', key: 'GG' }, guestCookie)).status, 403);

  // Member cannot change project settings.
  assert.equal((await call('PATCH', '/api/projects/CORE', { name: 'Nope' }, memberCookie)).status, 403);

  // Add guest as viewer: can read and comment but not edit.
  const users = (await call('GET', '/api/users')).json;
  const guest = users.find((u: any) => u.email === 'guest@acme.test');
  await call('PUT', `/api/projects/CORE/members/${guest.id}`, { role: 'viewer' });
  assert.equal((await call('GET', '/api/projects/CORE', undefined, guestCookie)).status, 200);
});

test('issue lifecycle: create, board move, labels, comments, activity', async () => {
  const proj = (await call('GET', '/api/projects/CORE')).json;
  assert.equal(proj.states.length, 6);
  const label = await call('POST', '/api/projects/CORE/labels', { name: 'ACC-DSP', color: '#22c55e' });
  const users = (await call('GET', '/api/users')).json;
  const member = users.find((u: any) => u.email === 'member@acme.test');

  const created = await call('POST', '/api/projects/CORE/issues', { title: 'Fix bidder timeout', priority: 'high', estimate: 3, label_ids: [label.json.id], assignee_ids: [member.id] });
  assert.equal(created.status, 200);
  assert.equal(created.json.key, 'CORE-1');
  assert.equal(created.json.state.category, 'backlog');

  // Member got a notification for the assignment.
  assert.equal((await call('GET', '/api/notifications/count', undefined, memberCookie)).json.unread, 1);

  const done = proj.states.find((s: any) => s.category === 'completed');
  const moved = await call('PATCH', '/api/issues/CORE-1', { state_id: done.id }, memberCookie);
  assert.equal(moved.status, 200);
  assert.ok(moved.json.completed_at);

  const guestEdit = await call('PATCH', '/api/issues/CORE-1', { title: 'x' }, guestCookie);
  assert.equal(guestEdit.status, 403);
  const guestComment = await call('POST', '/api/issues/CORE-1/comments', { body: 'Looks good @owner' }, guestCookie);
  assert.equal(guestComment.status, 200);

  // A mention added by editing a comment notifies once; saving again, or keeping an old mention, does not repeat it.
  const mentions = async () => (await call('GET', '/api/notifications', undefined, memberCookie)).json.filter((n: any) => n.kind === 'mention').length;
  const plain = await call('POST', '/api/issues/CORE-1/comments', { body: 'First draft' });
  const before = await mentions();
  await call('PATCH', `/api/comments/${plain.json.id}`, { body: '@member please check' });
  assert.equal(await mentions(), before + 1);
  await call('PATCH', `/api/comments/${plain.json.id}`, { body: '@member please check again' });
  assert.equal(await mentions(), before + 1);

  const timeline = (await call('GET', '/api/issues/CORE-1/timeline')).json;
  assert.ok(timeline.some((t: any) => t.item === 'activity' && t.field === 'state_id'));
  assert.ok(timeline.some((t: any) => t.item === 'comment'));

  const filtered = (await call('GET', `/api/issues?project=CORE&label=${label.json.id}&assignee=${member.id}`)).json;
  assert.equal(filtered.length, 1);
  assert.equal((await call('GET', '/api/issues?q=CORE-1')).json.length, 1);
});

test('sub-issues, links, sprints and burndown', async () => {
  const parent = (await call('POST', '/api/projects/CORE/issues', { title: 'Epic: retargeting MVP' })).json;
  const child = (await call('POST', '/api/projects/CORE/issues', { title: 'Child', parent_id: parent.id, estimate: 5 })).json;
  const detail = (await call('GET', `/api/issues/${parent.key}`)).json;
  assert.equal(detail.children.length, 1);
  assert.equal(detail.sub_issues.total, 1);

  assert.equal((await call('POST', `/api/issues/${child.key}/links`, { target: 'CORE-1', kind: 'blocked_by' })).status, 200);
  const childDetail = (await call('GET', `/api/issues/${child.key}`)).json;
  assert.equal(childDetail.links[0].kind, 'blocks');
  assert.equal(childDetail.links[0].direction, 'in');

  // Permissions: linking needs member on the issue; a target in a project you can't see is "not found".
  const denied = await call('POST', `/api/issues/${child.key}/links`, { target: 'CORE-1', kind: 'relates' }, guestCookie);
  assert.equal(denied.status, 403);
  assert.match(denied.json.error, /member permission required/);
  await call('POST', '/api/projects', { name: 'Secret', key: 'SEC', is_private: true });
  const secret = (await call('POST', '/api/projects/SEC/issues', { title: 'Hidden' })).json;
  const hidden = await call('POST', `/api/issues/${child.key}/links`, { target: secret.key, kind: 'relates' }, memberCookie);
  assert.equal(hidden.status, 404);
  assert.equal(hidden.json.error, `Issue ${secret.key} not found`);
  const missing = await call('POST', `/api/issues/${child.key}/links`, { target: 'SEC-999', kind: 'relates' }, memberCookie);
  assert.equal(missing.json.error, 'Issue SEC-999 not found', 'same answer as a hidden issue');

  const cycle = (await call('POST', '/api/projects/CORE/cycles', { goal: 'Ship MVP' })).json;
  assert.equal(cycle.name, 'CORE Sprint 1');
  await call('POST', '/api/issues/bulk', { ids: [child.id, 'CORE-1'], patch: { cycle_id: cycle.id } });
  const started = await call('POST', `/api/projects/CORE/cycles/${cycle.id}/start`, {});
  assert.equal(started.json.status, 'active');
  assert.equal((await call('POST', `/api/projects/CORE/cycles/${(await call('POST', '/api/projects/CORE/cycles', {})).json.id}/start`, {})).status, 409);
  const report = (await call('GET', `/api/projects/CORE/cycles/${cycle.id}/report`)).json;
  assert.equal(report.total_points, 8);
  assert.equal(report.done_points, 3);
  assert.ok(report.burndown.length > 1);

  const completed = await call('POST', `/api/projects/CORE/cycles/${cycle.id}/complete`, {});
  assert.equal(completed.status, 200);
  assert.equal((await call('GET', `/api/issues/${child.key}`)).json.cycle_id, null);
});

test('plane features: epics, pages, intake, archive, worklogs, analytics, search', async () => {
  // Epics are issues of an epic type; their direct children are the epic's issues (as imported from Jira).
  const epicType = (await call('GET', '/api/projects/CORE')).json.types.find((t: any) => t.is_epic);
  const mod = (await call('POST', '/api/projects/CORE/issues', { title: 'Bidder', type_id: epicType.id })).json;
  await call('PATCH', '/api/issues/CORE-1', { parent_id: mod.id });
  const mods = (await call('GET', '/api/projects/CORE/epics')).json;
  assert.equal(mods.length, 1);
  assert.equal(mods[0].key, mod.key);
  assert.equal(mods[0].total, 1);
  assert.equal(mods[0].done, 1);
  assert.equal((await call('GET', `/api/analytics?project=CORE&epic=${mod.id}`)).json.totals.total, 1);

  // Richer filters: epic (multi + none), status/label by name, story points, closed and updated windows.
  const ids = (url: string) => call('GET', url).then((r) => r.json.map((i: any) => i.key) as string[]);
  const coreAll = await ids('/api/issues?project=CORE');
  assert.deepEqual(await ids(`/api/issues?project=CORE&epic=${mod.id}`), ['CORE-1']);
  assert.deepEqual((await ids('/api/issues?project=CORE&epic=none')).sort(), coreAll.filter((k) => k !== 'CORE-1').sort());
  assert.equal((await ids(`/api/issues?project=CORE&epic=${mod.id},none`)).length, coreAll.length);
  const doneName = (await call('GET', '/api/issues/CORE-1')).json.state.name as string;
  assert.ok((await ids(`/api/issues?status=${encodeURIComponent(doneName.toUpperCase())}`)).includes('CORE-1'));
  assert.deepEqual(await ids('/api/issues?labelName=acc-dsp,nope'), ['CORE-1']);
  assert.equal((await ids('/api/issues?labelName=nope')).length, 0);
  const fives = await call('GET', '/api/issues?project=CORE&points=5').then((r) => r.json);
  assert.ok(fives.length > 0 && fives.every((i: any) => i.estimate === 5));
  assert.ok((await call('GET', '/api/issues?project=CORE&points=none').then((r) => r.json)).every((i: any) => i.estimate == null));
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const inHour = new Date(Date.now() + 3600_000).toISOString();
  assert.ok((await ids(`/api/issues?project=CORE&closedFrom=${hourAgo}&closedTo=${inHour}`)).includes('CORE-1'));
  assert.ok(!(await ids('/api/issues?project=CORE&closed=none')).includes('CORE-1'));
  assert.equal((await ids(`/api/issues?project=CORE&closedTo=${hourAgo}`)).length, 0);
  assert.equal((await ids(`/api/issues?project=CORE&updatedFrom=${hourAgo}`)).length, coreAll.length);
  assert.equal((await ids(`/api/issues?project=CORE&updatedFrom=${inHour}`)).length, 0);

  const page = (await call('POST', '/api/projects/CORE/pages', { title: 'Runbook', body: '# Deploy' })).json;
  assert.equal((await call('GET', `/api/pages/${page.id}`, undefined, memberCookie)).json.body, '# Deploy');
  const priv = (await call('POST', '/api/projects/CORE/pages', { title: 'Secret', is_private: true })).json;
  assert.equal((await call('GET', `/api/pages/${priv.id}`, undefined, memberCookie)).status, 404);

  // Guest (viewer) files into intake; it stays off the board until accepted.
  const req = await call('POST', '/api/projects/CORE/intake', { title: 'VPN is down' }, guestCookie);
  assert.equal(req.status, 200);
  assert.ok(!(await call('GET', '/api/issues?project=CORE')).json.some((i: any) => i.id === req.json.id));
  assert.equal((await call('GET', '/api/issues?project=CORE&intake=pending')).json.length, 1);
  await call('POST', `/api/issues/${req.json.key}/intake`, { action: 'accept' }, memberCookie);
  assert.ok((await call('GET', '/api/issues?project=CORE')).json.some((i: any) => i.id === req.json.id));

  assert.equal((await call('POST', `/api/issues/${req.json.key}/archive`)).status, 400);
  assert.equal((await call('POST', '/api/issues/CORE-1/archive')).status, 200);
  assert.ok(!(await call('GET', '/api/issues?project=CORE')).json.some((i: any) => i.key === 'CORE-1'));
  assert.equal((await call('GET', '/api/issues?project=CORE&archived=true')).json.length, 1);

  // Sweep: closed issues outside a current sprint are archived; open ones and the active sprint's Done stay.
  const coreP = (await call('GET', '/api/projects/CORE')).json;
  const doneState = coreP.states.find((s: any) => s.category === 'completed').id;
  const sprint = (await call('POST', '/api/projects/CORE/cycles', { name: 'Sweep sprint', status: 'active' })).json;
  const mk = async (title: string, extra: object = {}) => (await call('POST', '/api/projects/CORE/issues', { title, ...extra })).json;
  const loose = await mk('closed, no sprint', { state_id: doneState });
  const inSprint = await mk('closed, active sprint', { state_id: doneState, cycle_id: sprint.id });
  const open = await mk('still open');
  const parent = await mk('parent of an archived child');
  const child = await mk('closed child', { state_id: doneState, parent_id: parent.id });
  assert.equal((await call('POST', '/api/projects/CORE/archive-closed', {}, memberCookie)).status, 403);
  const dry = (await call('POST', '/api/projects/CORE/archive-closed', { dry_run: true })).json;
  assert.ok(dry.matching >= 2 && dry.archived === 0);
  assert.equal((await call('POST', '/api/projects/CORE/archive-closed', {})).json.archived, dry.matching);
  const left = (await call('GET', '/api/issues?project=CORE')).json.map((i: any) => i.key);
  assert.ok(!left.includes(loose.key) && !left.includes(child.key));
  assert.ok(left.includes(inSprint.key) && left.includes(open.key));
  // An archived child is gone from its parent's list and count.
  const parentNow = (await call('GET', `/api/issues/${parent.key}`)).json;
  assert.equal(parentNow.children.length, 0);
  assert.deepEqual(parentNow.sub_issues, { total: 0, done: 0 });
  assert.equal((await call('POST', '/api/projects/CORE/archive-closed', {})).json.archived, 0);

  assert.equal((await call('POST', `/api/issues/${req.json.key}/worklogs`, { minutes: 90 }, memberCookie)).status, 200);
  const a = (await call('GET', '/api/analytics?project=CORE')).json;
  assert.equal(a.totals.logged_minutes, 90);
  assert.equal(a.trend.length, 12);
  const today = new Date().toISOString().slice(0, 10);
  const ranged = (await call('GET', `/api/analytics?project=CORE&from=${today}&to=${today}`)).json;
  assert.equal(ranged.trend.length, 1);
  assert.equal(ranged.totals.logged_minutes, 90);
  const past = (await call('GET', '/api/analytics?project=CORE&from=2000-01-01&to=2000-12-31')).json;
  assert.equal(past.bucket, 'month');
  assert.equal(past.trend.length, 12);
  assert.equal(past.totals.total, 0);
  assert.equal(past.totals.logged_minutes, 0);

  // Completed-work report: archived-but-done issues still count; empty windows are empty; bad input is rejected.
  const rep = (await call('GET', `/api/reports/completed?project=CORE&from=${hourAgo}&to=${inHour}`)).json;
  const core1 = rep.issues.find((i: any) => i.key === 'CORE-1');
  assert.ok(core1 && core1.archived_at && core1.estimate === 3);
  assert.deepEqual(rep.labels.map((l: any) => l.name.toLowerCase()), ['acc-dsp']);
  assert.ok(rep.issues.every((i: any) => ['completed', 'cancelled'].includes(i.state.category)));
  assert.equal((await call('GET', `/api/reports/completed?from=2000-01-01T00:00:00Z&to=2000-01-02T00:00:00Z`)).json.issues.length, 0);
  assert.equal((await call('GET', '/api/reports/completed?from=nope&to=nope')).status, 400);

  const s = (await call('GET', '/api/search?q=Runbook')).json;
  assert.equal(s.pages.length, 1);
  const home = (await call('GET', '/api/home', undefined, memberCookie)).json;
  assert.equal(home.workspaceName, 'Acme');
});

test('issue type patch only touches the fields that were sent', async () => {
  const pid = (await call('GET', '/api/projects/CORE')).json.id;
  const created = (await call('POST', `/api/projects/${pid}/types`, { name: 'Breakdown', color: '#06b6d4', icon: 'subtask', is_subtask: true })).json;
  const recolored = (await call('PATCH', `/api/projects/${pid}/types/${created.id}`, { color: '#db2777' })).json;
  assert.equal(recolored.color, '#db2777');
  assert.equal(recolored.icon, 'subtask');
  assert.equal(recolored.is_subtask, 1);
  const reiconed = (await call('PATCH', `/api/projects/${pid}/types/${created.id}`, { icon: 'research' })).json;
  assert.equal(reiconed.icon, 'research');
  assert.equal(reiconed.is_subtask, 1);
  assert.equal(reiconed.name, 'Breakdown');
});

test('api tokens authenticate and CSRF guard blocks cross-origin cookies', async () => {
  const t = (await call('POST', '/api/me/tokens', { name: 'mcp' })).json;
  const res = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${t.token}` } });
  assert.equal(res.statusCode, 200);
  const bad = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'X', key: 'XX' }, headers: { cookie: ownerCookie, origin: 'https://evil.test', host: 'localhost' } });
  assert.equal(bad.statusCode, 403);
});

test('claude run requires a repo and api key', async () => {
  const r = await call('POST', '/api/issues/CORE-2/claude/runs', { mode: 'plan' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /repository/);
});

test('slack endpoints reject unsigned requests', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/slack/commands', payload: 'text=help', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 401);
});

test('signed slack slash command: help, show and mine', async () => {
  const crypto = await import('node:crypto');
  await call('PATCH', '/api/workspace', { slack_signing_secret: 'shh' });
  const users = (await call('GET', '/api/users')).json;
  const owner = users.find((u: any) => u.email === 'owner@acme.test');
  await call('PATCH', `/api/users/${owner.id}`, { slack_user_id: 'U123' });
  const send = (text: string) => {
    const body = new URLSearchParams({ user_id: 'U123', text, channel_id: 'C1', response_url: 'http://127.0.0.1:9/never' }).toString();
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = 'v0=' + crypto.createHmac('sha256', 'shh').update(`v0:${ts}:${body}`).digest('hex');
    return app.inject({ method: 'POST', url: '/api/slack/commands', payload: body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': ts, 'x-slack-signature': sig } });
  };
  const help = await send('help');
  assert.equal(help.statusCode, 200);
  assert.match(JSON.parse(help.body).text, /Tasklane commands/);
  const show = JSON.parse((await send('CORE-2')).body);
  assert.equal(show.response_type, 'in_channel');
  assert.match(show.text, /CORE-2/);
  assert.equal(show.blocks.at(-1).type, 'actions');
  const unknown = await send('U999-1');
  assert.match(JSON.parse(unknown.body).text, /not found/);
});

test('aggregated board: combines source projects, rejects own issues', async () => {
  const dsp = await call('POST', '/api/projects', { name: 'Demand Side Platform', key: 'DSPX' });
  const board = await call('POST', '/api/projects', { name: 'Core Management', key: 'COMX' });
  const core = (await call('GET', '/api/projects/CORE')).json;
  await call('POST', '/api/projects/DSPX/issues', { title: 'Bid shading' });

  assert.equal((await call('PATCH', '/api/projects/COMX', { source_project_ids: [board.json.id] })).status, 400);
  assert.equal((await call('PATCH', '/api/projects/DSPX', { source_project_ids: [core.id] })).status, 400, 'project with issues cannot aggregate');
  const r = await call('PATCH', '/api/projects/COMX', { source_project_ids: ['CORE', dsp.json.id] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.source_project_ids, [core.id, dsp.json.id]);
  assert.equal((await call('PATCH', '/api/projects/CORE', { source_project_ids: [board.json.id] })).status, 400);

  assert.equal((await call('POST', '/api/projects/COMX/issues', { title: 'Nope' })).status, 400);
  const list = await call('GET', '/api/issues?project=CORE,DSPX');
  assert.deepEqual([...new Set(list.json.map((i: any) => i.project_key))].sort(), ['CORE', 'DSPX']);

  const cleared = await call('PATCH', '/api/projects/COMX', { source_project_ids: null });
  assert.equal(cleared.json.source_project_ids, null);
});

test('project appearance: icon, background and uploaded images', async () => {
  const ok = await call('PATCH', '/api/projects/CORE', { icon: 'emoji:🚀', background: 'preset:ocean' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.icon, 'emoji:🚀');
  assert.equal(ok.json.background, 'preset:ocean');
  assert.equal((await call('PATCH', '/api/projects/CORE', { icon: 'lucide:Rocket', background: 'color:#0ea5e9' })).status, 200);
  assert.equal((await call('PATCH', '/api/projects/CORE', { icon: 'bi:rocket-takeoff' })).json.icon, 'bi:rocket-takeoff');
  assert.equal((await call('PATCH', '/api/projects/CORE', { icon: 'emoji:👩🏽‍💻' })).status, 200);
  for (const bad of [{ icon: 'javascript:alert(1)' }, { icon: 'bi:Bad Name' }, { icon: 'lucide:lowercase' }, { background: 'preset:nope' }, { background: 'url(x)' }, { icon: 'image:doesnotexist' }])
    assert.equal((await call('PATCH', '/api/projects/CORE', bad)).status, 400, JSON.stringify(bad));
  assert.equal((await call('PATCH', '/api/projects/CORE', { icon: 'emoji:⚡' }, memberCookie)).status, 403);

  const boundary = '----tl';
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5a50000000049454e44ae426082', 'hex');
  const form = (mime: string, data: Buffer) =>
    Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a"\r\nContent-Type: ${mime}\r\n\r\n`), data, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const upload = (mime: string, data: Buffer, cookie = ownerCookie) =>
    app.inject({ method: 'POST', url: '/api/projects/CORE/assets?kind=background', payload: form(mime, data), headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
  assert.equal((await upload('text/html', Buffer.from('<script>'))).statusCode, 400);
  assert.equal((await upload('image/png', png, memberCookie)).statusCode, 403);
  const up = await upload('image/png', png);
  assert.equal(up.statusCode, 200);
  const { ref, url } = JSON.parse(up.body);
  const got = await app.inject({ method: 'GET', url, headers: { cookie: memberCookie } });
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers['content-type'], 'image/png');
  assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401, 'assets need a session');
  assert.equal((await app.inject({ method: 'GET', url: '/api/project-assets/nope', headers: { cookie: ownerCookie } })).statusCode, 404);
  const set = await call('PATCH', '/api/projects/CORE', { background: ref, icon: ref });
  assert.equal(set.status, 200);
  assert.equal(set.json.background, ref);
  assert.equal((await call('PATCH', '/api/projects/CORE', { icon: null, background: null })).json.icon, null);
});

test('workspace logo upload, serve, replace and remove', async () => {
  const boundary = '----tl';
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5a50000000049454e44ae426082', 'hex');
  const form = (mime: string, data: Buffer) =>
    Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a"\r\nContent-Type: ${mime}\r\n\r\n`), data, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const upload = (mime: string, data: Buffer, cookie = ownerCookie) =>
    app.inject({ method: 'POST', url: '/api/workspace/logo', payload: form(mime, data), headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });

  assert.equal((await call('GET', '/api/workspace')).json.logoUrl, null);
  assert.equal((await app.inject({ method: 'GET', url: '/api/workspace/logo' })).statusCode, 404);
  assert.equal((await upload('image/svg+xml', Buffer.from('<svg/>'))).statusCode, 400);
  assert.equal((await upload('image/png', png, memberCookie)).statusCode, 403);

  const first = JSON.parse((await upload('image/png', png)).body).logoUrl;
  assert.match(first, /^\/api\/workspace\/logo\?v=/);
  assert.equal((await call('GET', '/api/workspace', undefined, memberCookie)).json.logoUrl, first);
  const got = await app.inject({ method: 'GET', url: first });
  assert.equal(got.statusCode, 200, 'logo is public so it works as the favicon');
  assert.equal(got.headers['content-type'], 'image/png');

  const second = JSON.parse((await upload('image/png', png)).body).logoUrl;
  assert.notEqual(second, first, 'a new upload changes the URL so caches refresh');
  assert.equal(fs.readdirSync(path.join(dir, 'uploads')).filter((f) => f.startsWith('workspace-logo-')).length, 1, 'old file is removed');

  assert.equal((await call('DELETE', '/api/workspace/logo', undefined, memberCookie)).status, 403);
  assert.equal((await call('DELETE', '/api/workspace/logo')).status, 200);
  assert.equal((await call('GET', '/api/workspace')).json.logoUrl, null);
  assert.equal((await app.inject({ method: 'GET', url: '/api/workspace/logo' })).statusCode, 404);
});

test('manual order: reorder a set of issues, move one next to another', async () => {
  await call('POST', '/api/projects', { name: 'Order', key: 'ORD' });
  const keys: string[] = [];
  for (const t of ['a', 'b', 'c', 'd', 'e']) keys.push((await call('POST', '/api/projects/ORD/issues', { title: t })).json.key);
  const order = async () => (await call('GET', '/api/issues?project=ORD&orderBy=position')).json.map((i: any) => i.title).join('');
  assert.equal(await order(), 'edcba'); // new issues go on top

  // Reorder a subset: the listed issues trade places, the others (c) stay put.
  const sub = await call('POST', '/api/projects/ORD/issues/reorder', { keys: [keys[0], keys[1], keys[3], keys[4]] });
  assert.equal(sub.status, 200);
  assert.equal(sub.json.moved, 4);
  assert.equal(await order(), 'abcde');
  assert.equal((await call('POST', '/api/projects/ORD/issues/reorder', { keys })).json.moved, 0);

  // Tied positions (as a Jira import leaves them) still end up in the requested order.
  for (const k of keys) await call('PATCH', `/api/issues/${k}`, { position: 7 });
  assert.equal(await order(), 'edcba');
  await call('POST', '/api/projects/ORD/issues/reorder', { keys: [keys[2], keys[0], keys[4], keys[1], keys[3]] });
  assert.equal(await order(), 'caebd');

  assert.equal((await call('POST', '/api/projects/ORD/issues/reorder', { key: keys[3], before: keys[2] })).status, 200);
  assert.equal(await order(), 'dcaeb');
  await call('POST', '/api/projects/ORD/issues/reorder', { key: keys[3], after: keys[1] });
  assert.equal(await order(), 'caebd');

  // Ordering is not an edit: no activity entries, and it is refused across projects, with duplicates, or for guests.
  const timeline = (await call('GET', `/api/issues/${keys[3]}/timeline`)).json;
  assert.deepEqual(timeline.filter((t: any) => t.item === 'activity').map((t: any) => t.field), ['created']);
  assert.equal((await call('POST', '/api/projects/ORD/issues/reorder', { keys: [keys[0], 'CORE-1'] })).status, 400);
  assert.equal((await call('POST', '/api/projects/ORD/issues/reorder', { keys: [keys[0], keys[0]] })).status, 400);
  assert.equal((await call('POST', '/api/projects/ORD/issues/reorder', { key: keys[0], before: keys[1], after: keys[2] })).status, 400);
  assert.equal((await call('POST', '/api/projects/ORD/issues/reorder', { keys }, guestCookie)).status, 404); // guests do not even see the project
});

test('bulk move to another project carries comments, epic colour and parent links', async () => {
  await call('POST', '/api/projects', { name: 'Source', key: 'MVA' });
  await call('POST', '/api/projects', { name: 'Target', key: 'MVB' });
  const src = (await call('GET', '/api/projects/MVA')).json;
  const epicType = src.types.find((t: any) => t.is_epic);
  const epic = (await call('POST', '/api/projects/MVA/issues', { title: 'Big epic', type_id: epicType.id })).json;

  // Epic colour: set, validated, shown on the children's parent and in the epics list.
  assert.equal((await call('PATCH', `/api/issues/${epic.key}`, { color: 'red' })).status, 400);
  assert.equal((await call('PATCH', `/api/issues/${epic.key}`, { color: '#123abc' })).status, 200);
  const child = (await call('POST', '/api/projects/MVA/issues', { title: 'Child', parent_id: epic.id })).json;
  assert.equal(child.parent.is_epic, 1);
  assert.equal(child.inherited_epic, null);
  // Deeper down the chain the epic is inherited: grandchild → child → epic.
  const grandchild = (await call('POST', '/api/projects/MVA/issues', { title: 'Grandchild', parent_id: child.id })).json;
  assert.equal(grandchild.parent.is_epic, 0);
  assert.deepEqual(grandchild.inherited_epic, { id: epic.id, key: epic.key, title: 'Big epic', color: '#123abc' });
  const deeper = (await call('GET', `/api/issues?project=MVA`)).json.find((i: any) => i.title === 'Grandchild');
  assert.equal(deeper.inherited_epic.id, epic.id);
  assert.equal((await call('DELETE', `/api/issues/${grandchild.key}`)).status, 200);
  assert.equal(child.parent.color, '#123abc');
  assert.equal((await call('GET', '/api/projects/MVA/epics')).json[0].color, '#123abc');

  await call('POST', `/api/issues/${child.key}/comments`, { body: 'keep me' });
  const other = (await call('POST', '/api/projects/MVA/issues', { title: 'Other' })).json;
  await call('POST', `/api/issues/${other.key}/links`, { target: child.key, kind: 'relates' });

  // Aggregated boards are not a destination.
  await call('POST', '/api/projects', { name: 'Combo', key: 'MVC' });
  await call('PATCH', '/api/projects/MVC', { source_project_ids: ['MVA', 'MVB'] });
  assert.equal((await call('POST', '/api/issues/bulk-move', { ids: [child.id], project: 'MVC' })).status, 400);
  // Someone who is not a member may not move anything.
  assert.notEqual((await call('POST', '/api/issues/bulk-move', { ids: [child.id], project: 'MVB' }, guestCookie)).status, 200);

  const moved = await call('POST', '/api/issues/bulk-move', { ids: [epic.id, child.id], project: 'MVB' });
  assert.equal(moved.status, 200);
  const [newEpic, newChild] = moved.json;
  assert.match(newEpic.key, /^MVB-/);
  assert.equal(newEpic.color, '#123abc');
  assert.equal(newEpic.type.is_epic, 1);
  // The child still belongs to the (moved) epic.
  assert.equal(newChild.parent.id, newEpic.id);
  assert.equal((await call('GET', `/api/issues/${epic.key}`)).status, 404);
  const timeline = (await call('GET', `/api/issues/${newChild.key}/timeline`)).json;
  assert.ok(timeline.some((t: any) => t.item === 'comment' && t.body === 'keep me'));
  assert.ok(timeline.some((t: any) => t.item === 'activity' && t.field === 'project' && t.old_value === child.key));
  const detail = (await call('GET', `/api/issues/${newChild.key}`)).json;
  assert.equal(detail.links.length, 1);
  assert.equal(detail.links[0].issue.key, other.key);
});

test('bulk move is all or none, refuses to drop an epic type and returns fresh rows', async () => {
  await call('POST', '/api/projects', { name: 'Epic source', key: 'MVE' });
  await call('POST', '/api/projects', { name: 'No epics', key: 'MVF' });
  await call('POST', '/api/projects', { name: 'Epic target', key: 'MVG' });
  const src = (await call('GET', '/api/projects/MVE')).json;
  const epic = (await call('POST', '/api/projects/MVE/issues', { title: 'Epic', type_id: src.types.find((t: any) => t.is_epic).id })).json;
  const child = (await call('POST', '/api/projects/MVE/issues', { title: 'Child', parent_id: epic.id })).json;
  const plain = (await call('POST', '/api/projects/MVE/issues', { title: 'Plain' })).json;

  // MVF has no epic type: the epic cannot go there, and neither does anything else in the same request.
  const noEpics = (await call('GET', '/api/projects/MVF')).json;
  assert.equal((await call('DELETE', `/api/projects/MVF/types/${noEpics.types.find((t: any) => t.is_epic).id}`)).status, 200);
  const refused = await call('POST', '/api/issues/bulk-move', { ids: [plain.id, epic.id], project: 'MVF' });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error ?? refused.json.message, /epic/);
  assert.equal((await call('GET', `/api/issues/${plain.key}`)).status, 200);
  assert.equal((await call('GET', `/api/issues/${epic.key}`)).status, 200);

  // The child is listed before its epic: the returned child points at the epic's new row.
  const moved = await call('POST', '/api/issues/bulk-move', { ids: [child.id, epic.id], project: 'MVG' });
  assert.equal(moved.status, 200);
  const [newChild, newEpic] = moved.json;
  assert.equal(newChild.parent.id, newEpic.id);
  assert.equal(newChild.parent.is_epic, 1);
});
