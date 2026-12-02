// Remote MCP connector: OAuth 2.1 (DCR + PKCE + consent in the Tasklane UI) and the Streamable HTTP endpoint.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-mcp-test-'));
process.env.TASKLANE_DATA_DIR = dir;
process.env.LOG_LEVEL = 'silent';
process.env.TASKLANE_BASE_URL = 'https://tasklane.vpn.example.com';
process.env.TASKLANE_PASSWORD_LOGIN = 'true';
const { buildApp } = await import('../server/index.ts');
const { run } = await import('../server/db.ts');
const app = await buildApp();

const HOST = { host: 'mcp.example.com', 'x-forwarded-proto': 'https' };
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
let ownerCookie = '';
let personalToken = '';

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

before(async () => {
  const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' } });
  ownerCookie = String(setup.headers['set-cookie']).split(';')[0];
  await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Core', key: 'CORE' }, headers: { cookie: ownerCookie } });
  personalToken = (await app.inject({ method: 'POST', url: '/api/me/tokens', payload: { name: 'cli' }, headers: { cookie: ownerCookie } })).json().token;
});

async function register() {
  const r = await app.inject({ method: 'POST', url: '/tasklane/mcp/register', headers: HOST, payload: { client_name: 'Claude', redirect_uris: [REDIRECT] } });
  assert.equal(r.statusCode, 201);
  return r.json().client_id as string;
}

/** Runs authorize → UI consent page → approve and returns the redirect back to the client. */
async function authorize(clientId: string, verifier: string) {
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const qs = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' });
  const a = await app.inject({ method: 'GET', url: `/tasklane/mcp/authorize?${qs}`, headers: HOST });
  assert.equal(a.statusCode, 302);
  const ui = new URL(a.headers.location as string);
  assert.equal(`${ui.origin}${ui.pathname}`, 'https://tasklane.vpn.example.com/connect/mcp');
  return ui.searchParams.get('req')!;
}

async function consent(clientId: string, verifier: string, decision = 'allow') {
  const req = await authorize(clientId, verifier);
  const info = await app.inject({ method: 'POST', url: '/api/mcp/authorize/inspect', headers: { cookie: ownerCookie }, payload: { req } });
  assert.equal(info.statusCode, 200);
  assert.equal(info.json().client_name, 'Claude');
  assert.equal(info.json().user.email, 'owner@acme.test');
  const ap = await app.inject({ method: 'POST', url: '/api/mcp/authorize/approve', headers: { cookie: ownerCookie }, payload: { req, decision } });
  assert.equal(ap.statusCode, 200);
  return { back: new URL(ap.json().redirect_url) };
}

async function rpc(token: string, method: string, params: any = {}, extraHeaders: Record<string, string> = {}) {
  const r = await app.inject({
    method: 'POST',
    url: '/tasklane/mcp',
    headers: { ...HOST, authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...extraHeaders },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
  return r;
}

test('discovery metadata', async () => {
  const pr = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource/tasklane/mcp', headers: HOST });
  assert.equal(pr.json().resource, 'https://mcp.example.com/tasklane/mcp');
  const as = await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server/tasklane/mcp', headers: HOST });
  assert.equal(as.json().token_endpoint, 'https://mcp.example.com/tasklane/mcp/token');
  assert.deepEqual(as.json().code_challenge_methods_supported, ['S256']);
});

test('unauthenticated MCP calls get 401 with resource metadata; personal tokens are refused', async () => {
  const r = await app.inject({ method: 'POST', url: '/tasklane/mcp', headers: HOST, payload: {} });
  assert.equal(r.statusCode, 401);
  assert.match(String(r.headers['www-authenticate']), /resource_metadata="https:\/\/mcp\.example\.com\/\.well-known\/oauth-protected-resource\/tasklane\/mcp"/);
  assert.equal((await rpc(personalToken, 'tools/list')).statusCode, 401);
});

test('unknown connector paths are a plain 404, not the SPA', async () => {
  const r = await app.inject({ method: 'GET', url: '/tasklane/mcp/anything', headers: HOST });
  assert.equal(r.statusCode, 404);
  assert.deepEqual(r.json(), { error: 'Not found' });
});

test('registration only accepts allowlisted redirect hosts', async () => {
  for (const uri of ['https://evil.example/cb', 'http://claude.ai/cb', 'javascript:alert(1)']) {
    const r = await app.inject({ method: 'POST', url: '/tasklane/mcp/register', headers: HOST, payload: { redirect_uris: [uri] } });
    assert.equal(r.statusCode, 400, uri);
  }
  const loop = await app.inject({ method: 'POST', url: '/tasklane/mcp/register', headers: HOST, payload: { redirect_uris: ['http://localhost:33418/callback'] } });
  assert.equal(loop.statusCode, 201);
});

test('full OAuth flow, MCP tools, refresh rotation and revocation', async () => {
  const clientId = await register();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const { back } = await consent(clientId, verifier);
  assert.equal(back!.origin + back!.pathname, REDIRECT);
  assert.equal(back!.searchParams.get('state'), 'xyz');
  const code = back!.searchParams.get('code')!;

  const bad = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code: 'nope', redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }) });
  assert.equal(bad.json().error, 'invalid_grant');

  const tok = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }) });
  assert.equal(tok.statusCode, 200, tok.body);
  const { access_token, refresh_token } = tok.json();
  assert.match(access_token, /^tlo_/);

  // Codes are one-shot.
  const replay = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }) });
  assert.equal(replay.statusCode, 400);

  const init = await rpc(access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.statusCode, 200, init.body);
  assert.equal(init.json().result.serverInfo.name, 'tasklane');

  // A client probing with a spec version we don't speak yet gets the 400 it falls back on; known versions pass.
  const probe = await rpc(access_token, 'server/discover', {}, { 'mcp-protocol-version': '2099-01-01' });
  assert.equal(probe.statusCode, 400, probe.body);
  assert.equal(probe.json().error.code, -32000);
  assert.match(probe.json().error.message, /Unsupported protocol version: 2099-01-01/);

  const list = await rpc(access_token, 'tools/list', {}, { 'mcp-protocol-version': '2025-06-18' });
  const names = list.json().result.tools.map((t: any) => t.name);
  for (const n of ['create_issue', 'search_issues', 'transition_issue', 'add_comment']) assert.ok(names.includes(n), n);
  // Server-side Claude runs can't be started over the public connector (prompt-injection blast radius).
  assert.ok(!names.includes('run_claude'));
  assert.ok(names.includes('get_claude_run'));
  const runCall = await rpc(access_token, 'tools/call', { name: 'run_claude', arguments: { key: 'CORE-1' } });
  assert.ok(runCall.json().error || runCall.json().result?.isError);

  const created = await rpc(access_token, 'tools/call', { name: 'create_issue', arguments: { project: 'CORE', title: 'From claude.ai', type: 'Bug', priority: 'high', assignees: ['me'] } });
  const out = created.json().result;
  assert.ok(!out.isError, out.content[0].text);
  assert.match(out.content[0].text, /Created \*\*CORE-1\*\*/);
  const issue = await app.inject({ method: 'GET', url: '/api/issues/CORE-1', headers: { cookie: ownerCookie } });
  assert.equal(issue.json().title, 'From claude.ai');
  assert.equal(issue.json().priority, 'high');

  const moved = await rpc(access_token, 'tools/call', { name: 'transition_issue', arguments: { key: 'CORE-1', state: 'done' } });
  assert.match(moved.json().result.content[0].text, /CORE-1: .* → \*\*Done\*\*/);

  // Manual order is readable (rank + position) and writable (move_issue, reorder_issues).
  for (const t of ['Second', 'Third']) await rpc(access_token, 'tools/call', { name: 'create_issue', arguments: { project: 'CORE', title: t } });
  const ranked = async () => (await rpc(access_token, 'tools/call', { name: 'search_issues', arguments: { project: 'CORE', order: 'rank' } })).json().result;
  const keysOf = (r: any) => r.structuredContent.result.map((i: any) => i.key).join(' ');
  await rpc(access_token, 'tools/call', { name: 'reorder_issues', arguments: { project: 'CORE', keys: ['CORE-2', 'CORE-1', 'CORE-3'] } });
  let r = await ranked();
  assert.equal(keysOf(r), 'CORE-2 CORE-1 CORE-3');
  assert.deepEqual(r.structuredContent.result.map((i: any) => i.rank), [1, 2, 3]);
  assert.equal(typeof r.structuredContent.result[0].position, 'number');
  assert.match(r.content[0].text, /# \| key/);
  const mv = await rpc(access_token, 'tools/call', { name: 'move_issue', arguments: { key: 'CORE-3', before: 'CORE-2' } });
  assert.ok(!mv.json().result.isError, mv.json().result.content[0].text);
  assert.equal(keysOf(await ranked()), 'CORE-3 CORE-2 CORE-1');
  const both = await rpc(access_token, 'tools/call', { name: 'move_issue', arguments: { key: 'CORE-3' } });
  assert.equal(both.json().result.isError, true);

  // get_issue carries comments and sub-issues in structuredContent too: clients that get it never show the text.
  await rpc(access_token, 'tools/call', { name: 'add_comment', arguments: { key: 'CORE-1', body: 'Looks good to me' } });
  await rpc(access_token, 'tools/call', { name: 'create_issue', arguments: { project: 'CORE', title: 'Child', parent: 'CORE-1' } });
  const full = (await rpc(access_token, 'tools/call', { name: 'get_issue', arguments: { key: 'CORE-1' } })).json().result;
  assert.match(full.content[0].text, /## Comments[\s\S]*Looks good to me/);
  assert.deepEqual(full.structuredContent.result.comments.map((c: any) => c.body), ['Looks good to me']);
  assert.equal(typeof full.structuredContent.result.comments[0].author, 'string');
  assert.deepEqual(full.structuredContent.result.sub_issues.map((c: any) => c.title), ['Child']);
  assert.deepEqual(full.structuredContent.result.links, []);

  // Archived issues: a text query still finds them (flagged), a plain listing does not unless asked.
  const child = await app.inject({ method: 'GET', url: '/api/issues/CORE-4', headers: { cookie: ownerCookie } });
  assert.equal(child.json().title, 'Child');
  (await import('../server/db.ts')).run('UPDATE issues SET archived_at = ? WHERE id = ?', [new Date().toISOString(), child.json().id]);
  const call0 = async (name: string, args: any) => (await rpc(access_token, 'tools/call', { name, arguments: args })).json().result;
  const search = async (args: any) => (await rpc(access_token, 'tools/call', { name: 'search_issues', arguments: { project: 'CORE', ...args } })).json().result.structuredContent.result;
  assert.deepEqual((await search({ query: 'Child' })).map((i: any) => [i.key, i.archived]), [['CORE-4', true]]);
  assert.deepEqual(await search({ query: 'Child', archived: 'exclude' }), []);
  assert.ok(!(await search({})).some((i: any) => i.key === 'CORE-4'));
  assert.deepEqual((await search({ archived: 'only' })).map((i: any) => i.key), ['CORE-4']);
  assert.equal((await search({ archived: 'include' })).length, 4);

  // Completion dates (CORE-1004): rows carry them, search filters on them (archived included), get_issue has the history.
  const { run: sql } = await import('../server/db.ts');
  sql(`UPDATE issues SET completed_at = '2026-10-31T23:59:59.000Z' WHERE id = (SELECT id FROM issues WHERE number = 1)`);
  await call0('transition_issue', { key: 'CORE-4', state: 'done' });
  await call0('transition_issue', { key: 'CORE-2', state: 'done' });
  await call0('update_issue', { key: 'CORE-2', estimate: 3, assignees: ['me'] });
  await call0('update_issue', { key: 'CORE-4', estimate: 2 });
  sql(`UPDATE issues SET completed_at = '2026-11-01T00:00:00.000Z' WHERE number = 2`);
  sql(`UPDATE issues SET completed_at = '2026-11-30T23:00:00.000Z' WHERE number = 4`);
  const nov = await search({ state_category: 'completed', completed_from: '2026-11-01', completed_to: '2026-11-30', order: 'completed' });
  assert.deepEqual(nov.map((i: any) => i.key), ['CORE-4', 'CORE-2']);
  assert.equal(nov[0].archived, true);
  assert.equal(nov[1].completed_at, '2026-11-01T00:00:00.000Z');
  assert.equal(typeof nov[1].created_at, 'string');
  const hist = (await call0('get_issue', { key: 'CORE-2' })).structuredContent.result;
  assert.deepEqual(hist.state_history.map((h: any) => h.to), ['Done']);
  assert.equal(hist.state_history[0].by, 'Owner');
  assert.match((await call0('get_issue', { key: 'CORE-2' })).content[0].text, /## State history[\s\S]*→ \*\*Done\*\*/);
  assert.match((await call0('search_issues', { completed_from: '2026-13-01' })).content[0].text, /Invalid date/);

  // Monthly report per developer: CORE-2 (mine, 3 pts) and CORE-4 (unassigned, archived, 2 pts); CORE-1 closed in October.
  const rep = await call0('completed_report', { month: '2026-11', project: 'CORE' });
  assert.ok(!rep.isError, rep.content[0].text);
  const rd = rep.structuredContent.result;
  assert.deepEqual(rd.period, { label: 'November 2026', from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual({ issues: rd.totals.issues, points: rd.totals.points }, { issues: 2, points: 5 });
  assert.deepEqual(rd.developers.map((d: any) => [d.name, d.issues, d.points, d.items.map((i: any) => i.key).join()]), [['Owner', 1, 3, 'CORE-2'], ['Unassigned', 1, 2, 'CORE-4']]);
  assert.match(rep.content[0].text, /# Completed: November 2026[\s\S]*## Owner — 1 issue · 3 pts/);
  const mine = (await call0('completed_report', { from: '2026-10-01', to: '2026-11-30', assignee: 'me' })).structuredContent.result;
  assert.deepEqual(mine.developers.map((d: any) => d.items.map((i: any) => i.key).join()), ['CORE-1,CORE-2']);
  assert.match((await call0('completed_report', { month: 'smarch' })).content[0].text, /Unknown month/);

  // Relations: cross-project, shown on both sides, idempotent, removable; clear errors.
  await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'DSP', key: 'DSP' }, headers: { cookie: ownerCookie } });
  const call = async (name: string, args: any) => (await rpc(access_token, 'tools/call', { name, arguments: args })).json().result;
  const linksOf = async (key: string) => (await call('get_issue', { key })).structuredContent.result.links.map((l: any) => `${l.type} ${l.key}`).sort();
  const dsp = await call('create_issue', { project: 'DSP', title: 'Follow-up', links: [{ type: 'relates', target: 'CORE-2' }, { type: 'is blocked by', target: 'CORE-3' }] });
  assert.ok(!dsp.isError, dsp.content[0].text);
  assert.match(dsp.content[0].text, /Linked: .*Relates to CORE-2/);
  assert.deepEqual(dsp.structuredContent.result.links.map((l: any) => `${l.type} ${l.key}`).sort(), ['blocked_by CORE-3', 'relates CORE-2']);
  assert.deepEqual(await linksOf('DSP-1'), ['blocked_by CORE-3', 'relates CORE-2']);
  assert.deepEqual(await linksOf('CORE-3'), ['blocks DSP-1']);
  assert.deepEqual(await linksOf('CORE-2'), ['relates DSP-1']);
  // Same relation again (either side, for 'relates') creates nothing new.
  assert.match((await call('link_issues', { key: 'CORE-2', target: 'DSP-1', type: 'relates' })).content[0].text, /^Already linked/);
  assert.match((await call('link_issues', { key: 'CORE-3', target: 'DSP-1', type: 'blocks' })).content[0].text, /^Already linked/);
  const dup = await call('link_issues', { key: 'CORE-1', target: 'DSP-1', type: 'duplicated_by' });
  assert.equal(dup.structuredContent.result.created, true);
  assert.deepEqual(await linksOf('DSP-1'), ['blocked_by CORE-3', 'duplicates CORE-1', 'relates CORE-2']);
  assert.ok((await call('list_link_types', {})).structuredContent.result.some((t: any) => t.type === 'blocked_by' && t.inverse === 'blocks'));
  // Errors: unknown type, unknown key, nothing to unlink; create_issue checks links before creating.
  assert.match((await call('link_issues', { key: 'CORE-1', target: 'DSP-1', type: 'causes' })).content[0].text, /Unknown relation type "causes"/);
  assert.match((await call('link_issues', { key: 'CORE-1', target: 'DSP-99', type: 'relates' })).content[0].text, /Issue DSP-99 not found/);
  assert.match((await call('unlink_issues', { key: 'CORE-1', target: 'CORE-2' })).content[0].text, /CORE-1 has no relation to CORE-2/);
  const badCreate = await call('create_issue', { project: 'DSP', title: 'Never', links: [{ type: 'relates', target: 'NOPE-1' }] });
  assert.equal(badCreate.isError, true);
  assert.deepEqual((await call('search_issues', { project: 'DSP' })).structuredContent.result.map((i: any) => i.key), ['DSP-1']);
  // Unlink one type from the inverse side, then everything that is left.
  assert.ok(!(await call('unlink_issues', { key: 'DSP-1', target: 'CORE-3', type: 'blocked_by' })).isError);
  assert.deepEqual(await linksOf('CORE-3'), []);
  assert.match((await call('unlink_issues', { key: 'DSP-1', target: 'CORE-3' })).content[0].text, /no relation/);
  // Unlinking refreshes the other project too, like linking does.
  const { bus } = await import('../server/events.ts');
  const seen: string[] = [];
  const off = bus.subscribe((e: any) => e.type === 'issue.updated' && seen.push(e.projectId));
  await call('unlink_issues', { key: 'CORE-2', target: 'DSP-1' });
  off();
  const dspId = (await app.inject({ method: 'GET', url: '/api/projects/DSP', headers: { cookie: ownerCookie } })).json().id;
  assert.ok(seen.includes(dspId), 'DSP project notified');
  await call('unlink_issues', { key: 'DSP-1', target: 'CORE-1', type: 'duplicates' });
  assert.deepEqual(await linksOf('DSP-1'), []);

  // Cancelled → Done starts a new completion date (CORE-1004 review); Done → Done would keep it.
  await call0('create_issue', { project: 'CORE', title: 'Revived' });
  const revivedKey = (await search({ query: 'Revived' }))[0].key;
  await call0('transition_issue', { key: revivedKey, state: 'cancelled' });
  sql(`UPDATE issues SET completed_at = '2026-10-15T00:00:00.000Z' WHERE title = 'Revived'`);
  await call0('transition_issue', { key: revivedKey, state: 'done' });
  const revived = (await call0('get_issue', { key: revivedKey })).structuredContent.result;
  assert.ok(revived.completed_at > '2026-10-15T00:00:00.000Z', revived.completed_at);

  // An issue moved to another project keeps a readable state history (names, not ids of the old project's states).
  assert.ok(!(await call0('move_to_project', { keys: [revivedKey], project: 'DSP' })).isError);
  const movedKey = (await call0('search_issues', { project: 'DSP', query: 'Revived' })).structuredContent.result[0].key;
  const movedHist = (await call0('get_issue', { key: movedKey })).structuredContent.result.state_history;
  assert.deepEqual(movedHist.map((h: any) => `${h.from} → ${h.to}`), ['Backlog → Cancelled', 'Cancelled → Done']);

  // Tool errors come back as isError results, not protocol errors.
  const missing = await rpc(access_token, 'tools/call', { name: 'get_issue', arguments: { key: 'CORE-999' } });
  assert.equal(missing.json().result.isError, true);

  // Connector tokens show up in the user's token list.
  const tokens = (await app.inject({ method: 'GET', url: '/api/me/tokens', headers: { cookie: ownerCookie } })).json();
  assert.ok(tokens.some((t: any) => t.kind === 'oauth' && t.name === 'Claude'));

  // Refresh rotates: new pair works, old access + refresh are dead.
  const ref = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'refresh_token', refresh_token, client_id: clientId }) });
  assert.equal(ref.statusCode, 200, ref.body);
  const next = ref.json();
  assert.equal((await rpc(access_token, 'tools/list')).statusCode, 401);
  assert.equal((await rpc(next.access_token, 'tools/list')).statusCode, 200);
  const again = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'refresh_token', refresh_token, client_id: clientId }) });
  assert.equal(again.statusCode, 400);

  // Expired access tokens are refused by the MCP endpoint and the REST API.
  run(`UPDATE api_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'oauth'`);
  assert.equal((await rpc(next.access_token, 'tools/list')).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${next.access_token}` } })).statusCode, 401);

  // Revoking from Settings deletes the token and its refresh token.
  const t = (await app.inject({ method: 'GET', url: '/api/me/tokens', headers: { cookie: ownerCookie } })).json().find((x: any) => x.kind === 'oauth');
  await app.inject({ method: 'DELETE', url: `/api/me/tokens/${t.id}`, headers: { cookie: ownerCookie } });
  const dead = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: clientId }) });
  assert.equal(dead.statusCode, 400);
});

test('wrong PKCE verifier is rejected', async () => {
  const clientId = await register();
  const { back } = await consent(clientId, 'a'.repeat(43));
  const r = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code: back!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: 'b'.repeat(43) }) });
  assert.equal(r.json().error, 'invalid_grant');
});

test('deny returns access_denied to the client', async () => {
  const { back } = await consent(await register(), 'c'.repeat(43), 'deny');
  assert.equal(back!.searchParams.get('error'), 'access_denied');
  assert.equal(back!.searchParams.get('code'), null);
});

test('consent needs a browser session and an untampered request', async () => {
  const req = await authorize(await register(), 'd'.repeat(43));
  const approve = (headers: Record<string, string>, r = req) => app.inject({ method: 'POST', url: '/api/mcp/authorize/approve', headers, payload: { req: r, decision: 'allow' } });
  assert.equal((await approve({})).statusCode, 401);
  assert.equal((await approve({ authorization: `Bearer ${personalToken}` })).statusCode, 401);
  assert.equal((await approve({ cookie: ownerCookie }, req.slice(0, -2) + 'xx')).statusCode, 400);
  assert.equal((await approve({ cookie: ownerCookie, origin: 'https://evil.example' })).statusCode, 403);
  // The consent API is not part of the public connector surface.
  assert.equal((await app.inject({ method: 'POST', url: '/tasklane/mcp/authorize/approve', headers: HOST, payload: {} })).statusCode, 404);
});

test('registered clients that never signed in are pruned after a day', async () => {
  const unused = await register();
  const used = await register();
  const { back } = await consent(used, 'e'.repeat(43));
  const tok = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code: back!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: used, code_verifier: 'e'.repeat(43) }) });
  assert.equal(tok.statusCode, 200);
  run(`UPDATE oauth_clients SET created_at = '2000-01-01T00:00:00.000Z' WHERE id IN (?, ?)`, [unused, used]);
  await register(); // registration triggers the prune
  const left = (await import('../server/db.ts')).all<{ id: string }>('SELECT id FROM oauth_clients WHERE id IN (?, ?)', [unused, used]).map((r) => r.id);
  assert.deepEqual(left, [used]);
});

test('monthRange and dayStart', async () => {
  const { monthRange, dayStart } = await import('../mcp/tools.ts');
  const today = new Date('2026-12-01T10:00:00Z');
  assert.deepEqual(monthRange('november', today), { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', label: 'November 2026' });
  assert.equal(monthRange('Dec', today).from, '2026-12-01T00:00:00.000Z');
  assert.equal(monthRange('january', today).from, '2026-01-01T00:00:00.000Z');
  assert.equal(monthRange('Nov 2025', today).from, '2025-11-01T00:00:00.000Z');
  assert.equal(monthRange('2026-02', today).to, '2026-03-01T00:00:00.000Z');
  assert.equal(monthRange('last month', new Date('2027-01-15T00:00:00Z')).from, '2026-12-01T00:00:00.000Z');
  assert.equal(monthRange('this month', today).label, 'December 2026');
  assert.throws(() => monthRange('ju', today), /Unknown month/);
  assert.equal(dayStart('2026-11-30', true), '2026-12-01T00:00:00.000Z');
  assert.throws(() => dayStart('30.11.2026'), /Invalid date/);
});
