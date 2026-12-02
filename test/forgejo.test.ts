// Forgejo integration: webhook signature, key matching, PR → state transitions, branch create/link/unlink,
// backfill from a git mirror, and the MCP tools. Forgejo itself is a small fake HTTP server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-forgejo-test-'));
const SECRET = 'whsec-test';
const REPO = 'acme/core-app';
const HTML = `https://git.example.com/${REPO}`;

// ---------- fake Forgejo ----------
interface Call { method: string; url: string; body: any; auth: string | undefined }
const calls: Call[] = [];
const branches = new Map<string, { name: string; commit: { id: string; message: string; timestamp: string } }>([
  ['main', { name: 'main', commit: { id: 'm1', message: 'init', timestamp: '2026-11-01T10:00:00Z' } }],
  ['hotfix-x', { name: 'hotfix-x', commit: { id: 'h1', message: 'hotfix', timestamp: '2026-11-02T10:00:00Z' } }],
]);
const pulls: any[] = [];
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method!, url: req.url!, body, auth: req.headers.authorization });
    const u = new URL(req.url!, 'http://x');
    const send = (status: number, json: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    };
    const p = u.pathname;
    if (p === '/api/v1/user') return send(200, { login: 'tasklane-bot' });
    if (p === '/api/v1/repos/search') return send(200, { ok: true, data: Number(u.searchParams.get('page')) > 1 ? [] : [{ full_name: REPO, html_url: HTML, default_branch: 'main', archived: false, empty: false, mirror: false }] });
    if (p === `/api/v1/repos/${REPO}/pulls`) return send(200, Number(u.searchParams.get('page')) > 1 ? [] : pulls);
    if (p === `/api/v1/repos/${REPO}/branches` && req.method === 'GET') return send(200, Number(u.searchParams.get('page')) > 1 ? [] : [...branches.values()]);
    if (p === `/api/v1/repos/${REPO}/branches` && req.method === 'POST') {
      if (branches.has(body.new_branch_name)) return send(409, { message: 'branch already exists' });
      if (!branches.has(body.old_ref_name)) return send(404, { message: 'not found' });
      const b = { name: body.new_branch_name, commit: { id: 'n1', message: 'init', timestamp: '2026-11-03T10:00:00Z' } };
      branches.set(b.name, b);
      return send(201, b);
    }
    const bm = /^\/api\/v1\/repos\/acme\/core-app\/branches\/(.+)$/.exec(p);
    if (bm) {
      const b = branches.get(decodeURIComponent(bm[1]));
      return b ? send(200, b) : send(404, { message: 'not found' });
    }
    if (/^\/api\/v1\/repos\/acme\/core-app\/issues\/\d+\/comments$/.test(p)) return send(201, { id: 1 });
    send(404, { message: `fake forgejo: no route ${req.method} ${p}` });
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const port = (fake.address() as any).port;

// ---------- a bare repo for the backfill (stands in for the git side of Forgejo) ----------
const gitBase = path.join(dir, 'git');
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@acme.test', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@acme.test' } }).toString();
fs.mkdirSync(path.join(gitBase, 'acme'), { recursive: true });
sh(dir, 'init', '-q', '--bare', '-b', 'main', path.join(gitBase, 'acme', 'core-app.git'));
// Serve partial clones like Forgejo does, so the mirror really has no trees (git ignores --filter for plain paths).
sh(path.join(gitBase, 'acme', 'core-app.git'), 'config', 'uploadpack.allowFilter', 'true');
const work = path.join(dir, 'work');
// Commits with real files: an empty tree is built into git, so it would never be "missing" from the mirror.
let n = 0;
const addCommit = (msg: string) => {
  fs.writeFileSync(path.join(work, `f${++n}.txt`), msg);
  sh(work, 'add', '-A');
  sh(work, 'commit', '-q', '-m', msg);
};
sh(dir, 'clone', '-q', path.join(gitBase, 'acme', 'core-app.git'), work);
addCommit('init');
fs.writeFileSync(path.join(work, '.mailmap'), 'Dev <dev@acme.test>\n');
addCommit('add mailmap');
sh(work, 'checkout', '-q', '-b', 'feature/CORE-2-sync');
addCommit('CORE-2: found by the backfill\n\nlonger body');
addCommit('unrelated XCORE-2 and CORE-29999');
sh(work, 'push', '-q', 'origin', 'main', 'feature/CORE-2-sync');

process.env.TASKLANE_DATA_DIR = path.join(dir, 'data');
process.env.LOG_LEVEL = 'silent';
process.env.TASKLANE_BASE_URL = 'https://tasklane.example.com';
process.env.FORGEJO_URL = `http://127.0.0.1:${port}`;
process.env.FORGEJO_TOKEN = 'fj-token';
process.env.FORGEJO_WEBHOOK_SECRET = SECRET;
process.env.TASKLANE_FORGEJO_GIT_BASE = `file://${gitBase}`;
process.env.TASKLANE_FORGEJO_SYNC_HOURS = '0';
const { buildApp } = await import('../server/index.ts');
const { syncForgejo, syncStatus } = await import('../server/services/forgejo.ts');
const app = await buildApp();
after(() => fake.close());

let cookie = '';
async function call(method: string, url: string, body?: any) {
  const res = await app.inject({ method: method as any, url, payload: body, headers: { cookie } });
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
}
async function hook(event: string, payload: any, secret = SECRET) {
  const raw = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const res = await app.inject({ method: 'POST', url: '/api/webhooks/forgejo', payload: raw, headers: { 'content-type': 'application/json', 'x-forgejo-event': event, 'x-forgejo-signature': sig } });
  return { status: res.statusCode, json: JSON.parse(res.body) };
}
const repository = { full_name: REPO, html_url: HTML, default_branch: 'main' };
const pr = (number: number, title: string, extra: Record<string, any> = {}) => ({
  number, title, body: '', html_url: `${HTML}/pulls/${number}`, state: 'open', merged: false,
  head: { ref: `feature/x-${number}`, sha: `s${number}` }, base: { ref: 'main' }, user: { login: 'mia', full_name: 'Mia Member', email: 'mia@acme.test' }, ...extra,
});
const state = async (key: string) => (await call('GET', `/api/issues/${key}`)).json.state.name;
const dev = async (key: string) => (await call('GET', `/api/issues/${key}/development`)).json;

before(async () => {
  const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' } });
  cookie = String(setup.headers['set-cookie']).split(';')[0];
  await call('POST', '/api/projects', { name: 'Core', key: 'CORE' });
  for (const t of ['Login page', 'Sync me', 'Third', 'Fourth']) await call('POST', '/api/projects/CORE/issues', { title: t });
});

test('new projects map PR events to In Review / In Progress; merged needs a Pending state', async () => {
  const p = (await call('GET', '/api/projects/CORE')).json;
  const byId = (sid: string | null) => p.states.find((s: any) => s.id === sid)?.name ?? null;
  assert.equal(byId(p.dev_state_pr_opened_id), 'In Review');
  assert.equal(byId(p.dev_state_pr_closed_id), 'In Progress');
  assert.equal(p.dev_state_pr_merged_id, null);
  const pending = await call('POST', '/api/projects/CORE/states', { name: 'Pending', color: '#f59e0b', category: 'started' });
  assert.equal(pending.status, 200);
  assert.equal((await call('PATCH', '/api/projects/CORE', { dev_state_pr_merged_id: pending.json.id, dev_repo: REPO })).status, 200);
  assert.equal((await call('PATCH', '/api/projects/CORE', { dev_state_pr_merged_id: 'nope' })).status, 400);
});

test('webhook rejects missing or wrong signatures', async () => {
  assert.equal((await hook('push', { repository }, 'wrong')).status, 401);
  const res = await app.inject({ method: 'POST', url: '/api/webhooks/forgejo', payload: { repository }, headers: { 'x-forgejo-event': 'push' } });
  assert.equal(res.statusCode, 401);
});

test('branches and commits are linked by key in the name or message', async () => {
  assert.equal((await hook('create', { ref: 'feature/core-1-login', ref_type: 'branch', sha: 'b1', repository })).status, 200);
  let d = await dev('CORE-1');
  assert.equal(d.configured, true);
  assert.deepEqual(d.branches.map((b: any) => b.ref), ['feature/core-1-login']);
  assert.equal(d.branches[0].url, `${HTML}/src/branch/feature/core-1-login`);

  await hook('push', {
    ref: 'refs/heads/feature/core-1-login', after: 'c4', repository,
    commits: [
      { id: 'c1', message: 'CORE-1: add the form\n\ndetails', timestamp: '2026-11-20T10:00:00Z', author: { name: 'Mia', email: 'mia@acme.test' } },
      { id: 'c2', message: "Merge branch 'main' into feature/core-1-login (CORE-1)", timestamp: '2026-11-20T11:00:00Z' },
      { id: 'c3', message: 'CORE-19 does not exist, CORE-10 neither', timestamp: '2026-11-20T12:00:00Z' },
      { id: 'c4', message: 'core_1 and CORE-2 together', timestamp: '2026-11-20T13:00:00Z' },
    ],
  });
  d = await dev('CORE-1');
  assert.deepEqual(d.commits.map((c: any) => c.ref).sort(), ['c1', 'c4']);
  assert.equal(d.commits.find((c: any) => c.ref === 'c1').title, 'CORE-1: add the form');
  assert.equal(d.branches[0].sha, 'c4');
  assert.deepEqual((await dev('CORE-2')).commits.map((c: any) => c.ref), ['c4']);
});

test('pull requests move issues: opened → In Review, merged → Pending, closed → In Progress', async () => {
  const before = calls.length;
  await hook('pull_request', { action: 'opened', number: 1, pull_request: pr(1, 'CORE-1 Login page'), repository });
  assert.equal(await state('CORE-1'), 'In Review');
  // One ticket card comment on the PR, linking back to Tasklane.
  const comment = calls.slice(before).find((c) => c.method === 'POST' && c.url.endsWith('/issues/1/comments'));
  assert.ok(comment, 'ticket card posted');
  assert.match(comment!.body.body, /https:\/\/tasklane\.example\.com\/issue\/CORE-1/);
  assert.equal(comment!.auth, 'token fj-token');
  await hook('pull_request', { action: 'synchronized', number: 1, pull_request: pr(1, 'CORE-1 Login page'), repository });
  assert.equal(calls.filter((c) => c.url.endsWith('/issues/1/comments')).length, 1, 'card is posted once');

  await hook('pull_request', { action: 'closed', number: 1, pull_request: pr(1, 'CORE-1 Login page', { state: 'closed', merged: true, merged_at: '2026-11-21T09:00:00Z' }), repository });
  assert.equal(await state('CORE-1'), 'Pending');
  assert.equal((await dev('CORE-1')).pull_requests[0].state, 'merged');

  await hook('pull_request', { action: 'opened', number: 2, pull_request: pr(2, 'CORE-2: sync'), repository });
  assert.equal(await state('CORE-2'), 'In Review');
  await hook('pull_request', { action: 'closed', number: 2, pull_request: pr(2, 'CORE-2: sync', { state: 'closed' }), repository });
  assert.equal(await state('CORE-2'), 'In Progress');

  // The automatic change is attributed to the Forgejo bot.
  const timeline = (await call('GET', '/api/issues/CORE-2/timeline')).json;
  const users = (await call('GET', '/api/users')).json;
  const change = timeline.filter((t: any) => t.item === 'activity' && t.field === 'state_id').at(-1);
  assert.equal(users.find((u: any) => u.id === change.actor_id)?.name, 'Forgejo');
});

test('an issue with another open PR stays in review when one PR merges', async () => {
  await hook('pull_request', { action: 'opened', number: 5, pull_request: pr(5, 'CORE-3 part 1'), repository });
  await hook('pull_request', { action: 'opened', number: 6, pull_request: pr(6, 'CORE-3 part 2'), repository });
  await hook('pull_request', { action: 'closed', number: 5, pull_request: pr(5, 'CORE-3 part 1', { state: 'closed', merged: true }), repository });
  assert.equal(await state('CORE-3'), 'In Review');
  await hook('pull_request', { action: 'closed', number: 6, pull_request: pr(6, 'CORE-3 part 2', { state: 'closed', merged: true }), repository });
  assert.equal(await state('CORE-3'), 'Pending');
});

test('done issues are never moved, and keys only in the PR body do not link', async () => {
  const p = (await call('GET', '/api/projects/CORE')).json;
  const done = p.states.find((s: any) => s.name === 'Done').id;
  await call('PATCH', '/api/issues/CORE-1', { state_id: done });
  await hook('pull_request', { action: 'opened', number: 7, pull_request: pr(7, 'CORE-1 follow-up'), repository });
  assert.equal(await state('CORE-1'), 'Done');

  await hook('pull_request', { action: 'opened', number: 8, pull_request: { ...pr(8, 'Refactor'), body: 'see CORE-4' }, repository });
  assert.equal((await dev('CORE-4')).pull_requests.length, 0);
  assert.equal(await state('CORE-4'), 'Backlog');
});

test('create a branch, link an existing one, and unlink', async () => {
  const c = await call('POST', '/api/issues/CORE-4/development/branches', {});
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.equal(c.json.branch, 'feature/CORE-4-fourth');
  assert.equal(c.json.repo, REPO);
  const post = calls.filter((x) => x.method === 'POST' && x.url === `/api/v1/repos/${REPO}/branches`).at(-1)!;
  assert.deepEqual(post.body, { new_branch_name: 'feature/CORE-4-fourth', old_ref_name: 'main' });
  assert.equal((await call('POST', '/api/issues/CORE-4/development/branches', {})).status, 409);
  assert.equal((await call('POST', '/api/issues/CORE-4/development/branches', { name: 'bad..name' })).status, 400);

  // Linking a branch without the key also links PRs opened from it.
  pulls.push(pr(9, 'Quick fix', { head: { ref: 'hotfix-x', sha: 'h1' } }));
  const l = await call('POST', '/api/issues/CORE-4/development/links', { repo: REPO, branch: 'hotfix-x' });
  assert.equal(l.status, 200, JSON.stringify(l.json));
  let d = await dev('CORE-4');
  assert.deepEqual(d.branches.map((b: any) => b.ref).sort(), ['feature/CORE-4-fourth', 'hotfix-x']);
  assert.deepEqual(d.pull_requests.map((p: any) => p.ref), ['9']);
  assert.equal((await call('POST', '/api/issues/CORE-4/development/links', { repo: REPO, branch: 'nope' })).status, 404);

  // Removing an automatic link keeps it hidden from later events.
  const commitLink = (await dev('CORE-2')).commits[0];
  assert.equal((await call('DELETE', `/api/issues/CORE-2/development/links/${commitLink.id}`)).status, 200);
  await hook('push', { ref: 'refs/heads/feature/core-1-login', after: 'c4', repository, commits: [{ id: 'c4', message: 'core_1 and CORE-2 together' }] });
  assert.equal((await dev('CORE-2')).commits.length, 0);
});

test('a branch created through the API (full ref in the event) is linked once', async () => {
  await hook('create', { ref: 'refs/heads/feature/CORE-3-api', ref_type: 'branch', sha: 'a1', repository });
  await hook('create', { ref: 'feature/CORE-3-api', ref_type: 'branch', sha: 'a1', repository });
  const names = (await dev('CORE-3')).branches.map((b: any) => b.ref);
  assert.deepEqual(names.filter((n: string) => n.includes('CORE-3-api')), ['feature/CORE-3-api']);
  await hook('delete', { ref: 'refs/heads/feature/CORE-3-api', ref_type: 'branch', repository });
  assert.ok(!(await dev('CORE-3')).branches.some((b: any) => b.ref.includes('CORE-3-api')));
});

test('deleting a branch removes its links', async () => {
  await hook('delete', { ref: 'feature/core-1-login', ref_type: 'branch', repository });
  assert.equal((await dev('CORE-1')).branches.length, 0);
});

test('backfill links branches and commits from git, and PRs from the API', async () => {
  pulls.push(pr(10, 'CORE-3: from the backfill', { state: 'closed', merged: true }));
  const stateBefore = await state('CORE-3');
  await syncForgejo();
  const st = syncStatus();
  assert.deepEqual(st.errors, []);
  assert.equal(st.repos_total, 1);
  assert.ok(st.last_sync);
  const d = await dev('CORE-2');
  assert.deepEqual(d.branches.map((b: any) => b.ref), ['feature/CORE-2-sync']);
  const commit = d.commits.find((c: any) => c.title === 'CORE-2: found by the backfill');
  assert.ok(commit, 'commit linked from the mirror');
  assert.equal(commit.head, 'feature/CORE-2-sync');
  assert.equal(commit.url, `${HTML}/commit/${commit.ref}`);
  assert.ok(!d.commits.some((c: any) => /XCORE/.test(c.title)), 'XCORE-2 is not CORE-2');
  // The branch created through the API is not in git, so the backfill drops it; PRs are linked but nothing moves.
  assert.ok((await dev('CORE-3')).pull_requests.some((p: any) => p.ref === '10'));
  assert.equal(await state('CORE-3'), stateBefore);
  // The mirror authenticates per command; no token is written to disk.
  const cfg = fs.readFileSync(path.join(process.env.TASKLANE_DATA_DIR!, 'forgejo-mirrors', 'acme', 'core-app.git', 'config'), 'utf8');
  assert.ok(!cfg.includes('fj-token'));
  // The mirror is commits-only (no trees), like production.
  const mirrorDir = path.join(process.env.TASKLANE_DATA_DIR!, 'forgejo-mirrors', 'acme', 'core-app.git');
  assert.match(fs.readFileSync(path.join(mirrorDir, 'config'), 'utf8'), /partialclonefilter = tree:0/);
  // Second run fetches instead of cloning.
  addCommit('CORE-2: second sync');
  sh(work, 'push', '-q', 'origin', 'feature/CORE-2-sync');
  await syncForgejo();
  assert.ok((await dev('CORE-2')).commits.some((c: any) => c.title === 'CORE-2: second sync'));
  assert.deepEqual(syncStatus().errors, []);
});

test('repos and branches for the pickers', async () => {
  const repos = (await call('GET', '/api/forgejo/repos?q=core')).json;
  assert.deepEqual(repos.map((r: any) => r.full_name), [REPO]);
  const b = (await call('GET', `/api/forgejo/branches?repo=${REPO}&q=hot`)).json;
  assert.deepEqual(b.map((x: any) => x.name), ['hotfix-x']);
  const ws = (await call('GET', '/api/workspace')).json;
  assert.equal(ws.forgejo.tokenConfigured, true);
  assert.equal(ws.forgejo.webhookSecretConfigured, true);
  const status = (await call('GET', '/api/forgejo/status')).json;
  assert.equal(status.repos, 1);
});

test('MCP: get_issue shows development, create_branch / link_branch / list_repos work', async () => {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { registerTasklaneTools, parseApiResponse } = await import('../mcp/tools.ts');
  const api = async (method: string, url: string, body?: unknown) => {
    const r = await app.inject({ method: method as any, url, payload: body as any, headers: { cookie } });
    return parseApiResponse(method, url, r.statusCode, r.body);
  };
  const server = new McpServer({ name: 't', version: '0' });
  registerTasklaneTools(server, api as any, 'https://tasklane.example.com');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'c', version: '0' });
  await client.connect(b);
  const text = (r: any) => r.content.map((c: any) => c.text).join('\n');

  const gi = await client.callTool({ name: 'get_issue', arguments: { key: 'CORE-2' } });
  assert.match(text(gi), /## Development/);
  assert.match(text(gi), /feature\/CORE-2-sync/);
  assert.ok((gi.structuredContent as any).result.development.branches.length >= 1);

  const repos = await client.callTool({ name: 'list_repos', arguments: { query: 'core' } });
  assert.match(text(repos), /acme\/core-app/);

  const cb = await client.callTool({ name: 'create_branch', arguments: { key: 'CORE-3' } });
  assert.ok(!cb.isError, text(cb));
  assert.match(text(cb), /feature\/CORE-3-third/);
  assert.match(text(cb), /git fetch origin && git switch feature\/CORE-3-third/);

  const lb = await client.callTool({ name: 'link_branch', arguments: { key: 'CORE-3', repo: REPO, branch: 'main' } });
  assert.ok(!lb.isError, text(lb));
  const bad = await client.callTool({ name: 'link_branch', arguments: { key: 'CORE-3', repo: REPO, branch: 'nope' } });
  assert.ok(bad.isError);
});
