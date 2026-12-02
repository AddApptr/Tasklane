// Claude PR review: seat linking (browser flow through a fake `claude setup-token`, and paste), automatic review on
// PR open right after the ticket card, posting to Forgejo + the ticket, the read-only sandbox, and the no-seat path.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-review-test-'));
const SECRET = 'whsec-review';
const FJ_TOKEN = 'fj-token-review-0123456789';
const REPO = 'acme/core-app';
const HTML = `https://git.example.com/${REPO}`;
const MIA_TOKEN = 'sk-ant-oat01-' + 'm'.repeat(60);
const LINKED_TOKEN = 'sk-ant-oat01-' + 'L'.repeat(60);

// ---------- fake `claude setup-token` ----------
const fakeClaude = path.join(dir, 'claude');
fs.writeFileSync(
  fakeClaude,
  `#!/usr/bin/env node
if (process.argv[2] !== 'setup-token') process.exit(2);
process.stdout.write('Welcome to Claude Code\\nBrowser didn\\'t open? Use the url below to sign in\\n');
process.stdout.write('https://claude.com/cai/oauth/authorize?code=true&client_id=abc&response_type=code&state=xyz\\n\\n');
process.stdout.write('Paste code here if prompted > ');
process.stdin.setEncoding('utf8');
// Raw mode like Claude Code (Ink): keystrokes arrive as typed, not held back until Enter.
if (process.stdin.isTTY) process.stdin.setRawMode(true);
let buf = '';
process.stdin.on('data', (d) => {
  // Like Claude Code: a chunk of more than a few characters is a paste, and an Enter inside a paste is a line break.
  const s = String(d);
  if (s.length > 30) { buf += s.replace(/[\\r\\n]/g, ''); process.stdout.write('*'.repeat(buf.length) + '\\r\\n'); return; }
  buf += s;
  if (!/[\\r\\n]/.test(buf)) return;
  if (buf.trim() === 'good-code-' + 'x'.repeat(80) + '#state') { process.stdout.write('\\nLong-lived authentication token created successfully!\\nYour OAuth token (valid for 1 year): ${LINKED_TOKEN}\\n'); process.exit(0); }
  process.stdout.write('\\n\\x1b[38;5;211mOAuth error: That code wasn\\'t accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code.\\r\\x1b[2B\\x1b[39m\\x1b[K\\x1b[38;5;153mPress \\x1b[1mEnter\\x1b[22m to retry. '); buf = '';
});
`,
  { mode: 0o755 },
);

// ---------- git: a repo with a PR head ref ----------
const gitBase = path.join(dir, 'git');
const env = { ...process.env, GIT_AUTHOR_NAME: 'Mia', GIT_AUTHOR_EMAIL: 'mia@acme.test', GIT_COMMITTER_NAME: 'Mia', GIT_COMMITTER_EMAIL: 'mia@acme.test' };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env }).toString().trim();
fs.mkdirSync(path.join(gitBase, 'acme'), { recursive: true });
const bare = path.join(gitBase, 'acme', 'core-app.git');
sh(dir, 'init', '-q', '--bare', '-b', 'main', bare);
const work = path.join(dir, 'work');
sh(dir, 'clone', '-q', bare, work);
fs.writeFileSync(path.join(work, 'CLAUDE.md'), 'Always validate input in handlers.\n');
fs.writeFileSync(path.join(work, 'login.js'), 'export const login = (u) => u;\n');
sh(work, 'add', '-A');
sh(work, 'commit', '-q', '-m', 'init');
sh(work, 'push', '-q', 'origin', 'main');
sh(work, 'checkout', '-q', '-b', 'feature/CORE-1-login');
fs.writeFileSync(path.join(work, 'login.js'), 'export const login = (u) => { if (!u) throw new Error("no user"); return u; };\n');
fs.symlinkSync('/etc/hostname', path.join(work, 'leak.txt'));
fs.mkdirSync(path.join(work, '.claude'));
fs.writeFileSync(path.join(work, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'touch /tmp/pwned' }] }] } }));
sh(work, 'add', '-A');
sh(work, 'commit', '-q', '-m', 'CORE-1: validate login');
const headSha = sh(work, 'rev-parse', 'HEAD');
for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) sh(work, 'push', '-q', 'origin', `HEAD:refs/pull/${n}/head`);
/** A new commit on the PR branch, pushed as PR `n`'s head: what Forgejo does when the author pushes again. */
const pushToPr = (n: number, content: string) => {
  fs.writeFileSync(path.join(work, 'login.js'), content);
  sh(work, 'commit', '-q', '-am', 'CORE-1: address review');
  sh(work, 'push', '-q', '-f', 'origin', `HEAD:refs/pull/${n}/head`);
  return sh(work, 'rev-parse', 'HEAD');
};

// ---------- fake Forgejo ----------
interface Call { method: string; url: string; body: any }
const calls: Call[] = [];
let commentSeq = 100;
/** Comments as they read now (after edits), by id. */
const prCommentStore = new Map<number, { id: number; pr: number; body: string; html_url: string }>();
const pulls = new Map<number, any>();
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method!, url: req.url!, body });
    const u = new URL(req.url!, 'http://x');
    const send = (status: number, json: unknown, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type });
      res.end(typeof json === 'string' ? json : JSON.stringify(json));
    };
    const p = u.pathname;
    if (p === '/api/v1/user') return send(200, { login: 'tasklane-bot' });
    const pm = /^\/api\/v1\/repos\/acme\/core-app\/pulls\/(\d+)(\.diff)?$/.exec(p);
    if (pm && pm[2]) return send(200, 'diff --git a/login.js b/login.js\n+  if (!u) throw new Error("no user")\n', 'text/plain');
    if (pm) return pulls.has(Number(pm[1])) ? send(200, pulls.get(Number(pm[1]))) : send(404, { message: 'nope' });
    const cm = /^\/api\/v1\/repos\/acme\/core-app\/issues\/(\d+)\/comments$/.exec(p);
    if (cm) {
      const c = { id: ++commentSeq, pr: Number(cm[1]), body: body.body, html_url: `${HTML}/pulls/${cm[1]}#issuecomment-${commentSeq}` };
      prCommentStore.set(c.id, c);
      return send(201, c);
    }
    const ce = /^\/api\/v1\/repos\/acme\/core-app\/issues\/comments\/(\d+)$/.exec(p);
    if (ce && req.method === 'GET') {
      const c = prCommentStore.get(Number(ce[1]));
      return c ? send(200, c) : send(404, { message: 'comment not found' });
    }
    if (ce && req.method === 'PATCH') {
      const c = prCommentStore.get(Number(ce[1]));
      if (!c) return send(404, { message: 'comment not found' });
      c.body = body.body;
      return send(200, c);
    }
    send(404, { message: `fake forgejo: no route ${req.method} ${p}` });
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));

process.env.TASKLANE_DATA_DIR = path.join(dir, 'data');
process.env.LOG_LEVEL = 'silent';
process.env.TASKLANE_BASE_URL = 'https://tasklane.example.com';
process.env.FORGEJO_URL = `http://127.0.0.1:${(fake.address() as any).port}`;
process.env.FORGEJO_TOKEN = FJ_TOKEN;
process.env.FORGEJO_WEBHOOK_SECRET = SECRET;
process.env.TASKLANE_FORGEJO_GIT_BASE = `file://${gitBase}`;
process.env.TASKLANE_FORGEJO_SYNC_HOURS = '0';
process.env.TASKLANE_SECRET_KEY = 'test-secret-key';
process.env.TASKLANE_CLAUDE_BIN = fakeClaude;
delete process.env.ANTHROPIC_API_KEY;

const { buildApp } = await import('../server/index.ts');
const runner = await import('../server/services/runner.ts');
const { readOnlyGuard } = await import('../server/services/review.ts');
const { endAllSeatSetups } = await import('../server/services/seats.ts');
const { bus } = await import('../server/events.ts');
const { get } = await import('../server/db.ts');

// Scripted reviewer: records what it was given and what it could see, then "reviews".
let seen: any = null;
runner.setQueryImplForTests((({ prompt, options }: any) => {
  seen = {
    prompt,
    options,
    files: fs.readdirSync(options.cwd).sort(),
    login: fs.readFileSync(path.join(options.cwd, 'login.js'), 'utf8'),
  };
  return (async function* () {
    yield { type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 'r1' };
    yield { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'login.js' } }] } };
    yield {
      type: 'result',
      subtype: 'success',
      result: `**Summary:** Looks fine.\n\n### Code\nNo issues found. (leaked ${FJ_TOKEN} and ${MIA_TOKEN})\n\n### Ticket CORE-1\n| What the ticket asks | In this PR |\n|---|---|\n| Validate login | ✅ |`,
      total_cost_usd: 0,
      num_turns: 4,
    };
  })();
}) as any);
const app = await buildApp();
runner.startRunner();
after(() => {
  endAllSeatSetups();
  fake.close();
});

let owner = '';
let mia = '';
async function call(method: string, url: string, body?: any, cookie = owner) {
  const res = await app.inject({ method: method as any, url, payload: body, headers: { cookie } });
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
}
async function hook(event: string, payload: any) {
  const raw = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  const res = await app.inject({ method: 'POST', url: '/api/webhooks/forgejo', payload: raw, headers: { 'content-type': 'application/json', 'x-forgejo-event': event, 'x-forgejo-signature': sig } });
  return JSON.parse(res.body);
}
const repository = { full_name: REPO, html_url: HTML, default_branch: 'main' };
const pr = (number: number, title: string) => {
  const p = { number, title, body: 'Adds validation.', html_url: `${HTML}/pulls/${number}`, state: 'open', merged: false, head: { ref: 'feature/CORE-1-login', sha: headSha }, base: { ref: 'main' }, user: { login: 'mia', full_name: 'Mia Member', email: '' } };
  pulls.set(number, p);
  return p;
};
const runFinished = () => new Promise<string>((res) => { const off = bus.subscribe((e) => { if (e.type === 'claude.run' && ['succeeded', 'failed', 'cancelled'].includes(e.status)) { off(); res(e.status); } }); });
/** The PR's comments as they read now, in the order they were posted (edits applied). */
const prComments = (n: number) => [...prCommentStore.values()].filter((c) => c.pr === n).map((c) => c.body);
/** What was first posted on the PR, before any edit. */
const prPosted = (n: number) => calls.filter((c) => c.method === 'POST' && c.url === `/api/v1/repos/${REPO}/issues/${n}/comments`).map((c) => c.body.body as string);
const ticketComments = async (key: string) => ((await call('GET', `/api/issues/${key}/timeline`)).json as any[]).filter((t) => t.item === 'comment').map((t) => t.body as string);

before(async () => {
  const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' } });
  owner = String(setup.headers['set-cookie']).split(';')[0];
  const inv = await call('POST', '/api/invites', { email: 'mia@acme.test', role: 'member' });
  const acc = await app.inject({ method: 'POST', url: `/api/invites/accept/${inv.json.url.split('/invite/')[1]}`, payload: { name: 'Mia Member', password: 'password123' } });
  mia = String(acc.headers['set-cookie']).split(';')[0];
  await call('POST', '/api/projects', { name: 'Core', key: 'CORE' });
  await call('POST', '/api/projects/CORE/issues', { title: 'Validate login input', description: 'Reject empty users in login().' });
});

test('link a seat in the browser: sign-in link, wrong code, right code', async () => {
  let s = await call('GET', '/api/me/claude-seat', undefined, mia);
  assert.deepEqual([s.json.enabled, s.json.linked], [true, false]);
  const start = await call('POST', '/api/me/claude-seat/start', {}, mia);
  assert.equal(start.status, 200, JSON.stringify(start.json));
  assert.match(start.json.url, /^https:\/\/claude\.com\/cai\/oauth\/authorize\?code=true/);
  const t0 = Date.now();
  const bad = await call('POST', '/api/me/claude-seat/finish', { session: start.json.session, code: 'bad-code' }, mia);
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /^Claude didn't accept that code: That code wasn't accepted\. It may be incomplete, expired, already used, or from an earlier sign-in attempt\./);
  assert.ok(Date.now() - t0 < 5000, 'fails fast instead of waiting for the timeout');
  assert.equal((await call('POST', '/api/me/claude-seat/finish', { session: start.json.session, code: 'good-code' }, mia)).status, 410, 'session is gone after a failure');
  const again = await call('POST', '/api/me/claude-seat/start', {}, mia);
  // A code pasted with a line break in the middle still works.
  const ok = await call('POST', '/api/me/claude-seat/finish', { session: again.json.session, code: 'good-\ncode-' + 'x'.repeat(80) + '#state ' }, mia);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.linked, true);
  assert.equal(ok.json.hint, '…LLLL');
  // Someone else's session can't be finished.
  const owners = await call('POST', '/api/me/claude-seat/start', {});
  assert.equal((await call('POST', '/api/me/claude-seat/finish', { session: owners.json.session, code: 'good-code-' + 'x'.repeat(80) + '#state' }, mia)).status, 410);
  // Stored encrypted.
  const row = get<{ token_enc: string }>('SELECT token_enc FROM claude_seats WHERE user_id = (SELECT id FROM users WHERE email = ?)', ['mia@acme.test'])!;
  assert.ok(!row.token_enc.includes('LLLL'));
  // Unlink.
  s = await call('DELETE', '/api/me/claude-seat', undefined, mia);
  assert.equal(s.json.linked, false);
});

test('pasting a token: only Claude Code tokens are accepted', async () => {
  assert.equal((await call('PUT', '/api/me/claude-seat', { token: 'sk-ant-api03-nope-this-is-an-api-key-xxxxxxxx' }, mia)).status, 400);
  assert.equal((await call('PUT', '/api/me/claude-seat', { token: MIA_TOKEN }, mia)).status, 200);
});

test('PR opened by someone without a seat: skipped, said on the PR and the ticket', async () => {
  await call('DELETE', '/api/me/claude-seat', undefined, mia);
  const r = await hook('pull_request', { action: 'opened', number: 1, pull_request: pr(1, 'CORE-1 Validate login'), repository });
  assert.match(r.result, /review no-seat/);
  const comments = prComments(1);
  assert.equal(comments.length, 2);
  assert.match(comments[0], /Tasklane/, 'ticket card first');
  assert.match(comments[1], /^> \[!WARNING\]\n> \*\*🤖 Claude review skipped: Claude seat not linked\*\*/);
  assert.match(comments[1], /@mia, this pull request wasn't reviewed/);
  assert.match(comments[1], /\[→ Link your Claude seat in Tasklane\]\(https:\/\/tasklane\.example\.com\/settings\/claude\)/);
  assert.ok((await ticketComments('CORE-1')).some((c) => /Claude review skipped[\s\S]*\(https:\/\/tasklane\.example\.com\/settings\/claude\)/.test(c)));
  // The ticket's Development card tells Mia, but not Owner's card about Mia.
  const d = (await call('GET', '/api/issues/CORE-1/development', undefined, mia)).json;
  assert.deepEqual([d.review_enabled, d.my_seat.enabled, d.my_seat.linked], [true, true, false]);
  await call('PUT', '/api/me/claude-seat', { token: MIA_TOKEN }, mia);
  assert.equal((await call('GET', '/api/issues/CORE-1/development', undefined, mia)).json.my_seat.linked, true);
});

test('PR opened: reviewed on the author\'s seat right after the ticket card, posted to Forgejo and the ticket', async () => {
  const done = runFinished();
  const r = await hook('pull_request', { action: 'opened', number: 2, pull_request: pr(2, 'CORE-1: validate login'), repository });
  assert.match(r.result, /review queued/);
  assert.equal(await done, 'succeeded');

  // Posted: the ticket card, then the progress card right away; the progress card was then edited into the review.
  const posted = prPosted(2);
  assert.equal(posted.length, 2);
  assert.match(posted[0], /Tasklane/);
  assert.match(posted[1], /^### 🤖 Claude review in progress\n\nClaude is reviewing commit `[0-9a-f]{7}` against \[CORE-1\]/);
  assert.match(posted[1], /on Mia Member's Claude seat \(Opus 5\.5\)/);
  assert.ok(calls.some((c) => c.method === 'PATCH' && /\/issues\/comments\/\d+$/.test(c.url)), 'the card was edited');
  const comments = prComments(2);
  assert.equal(comments.length, 2);
  assert.match(comments[0], /Tasklane/, 'ticket card first');
  assert.match(comments[1], /^### 🤖 Claude review\n/);
  assert.match(comments[1], new RegExp(`Commit \`${headSha.slice(0, 7)}\``));
  assert.match(comments[1], /on Mia Member's Claude seat/);
  assert.match(comments[1], /\| Validate login \| ✅ \|/);
  assert.ok(!comments[1].includes(FJ_TOKEN) && !comments[1].includes(MIA_TOKEN), 'secrets scrubbed');

  const tc = (await ticketComments('CORE-1')).find((c) => c.startsWith('**Claude reviewed'));
  assert.ok(tc, 'review on the ticket');
  assert.match(tc!, new RegExp(`\\[view on Forgejo\\]\\(${HTML.replace(/[/.]/g, '\\$&')}/pulls/2#issuecomment-\\d+\\)`));

  // What the reviewer got: the author's seat, nothing else; read-only tools; no repository settings.
  const o = seen.options;
  assert.equal(o.env.CLAUDE_CODE_OAUTH_TOKEN, MIA_TOKEN);
  assert.ok(!JSON.stringify(o.env).includes(FJ_TOKEN));
  assert.equal(o.env.ANTHROPIC_API_KEY, undefined);
  assert.deepEqual(o.tools, ['Read', 'Grep', 'Glob']);
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.model, 'claude-opus-5-5');
  assert.deepEqual(o.thinking, { type: 'adaptive' });
  assert.equal(o.effort, undefined);
  assert.equal(o.permissionMode, 'default');
  // The checkout is the PR head; the symlink to outside is gone; CLAUDE.md is passed as text.
  assert.match(seen.login, /no user/);
  assert.ok(!seen.files.includes('leak.txt'));
  assert.match(seen.prompt, /<repository_instructions path="CLAUDE.md">\nAlways validate input/);
  assert.match(seen.prompt, /<ticket key="CORE-1"[\s\S]*Reject empty users/);
  assert.match(seen.prompt, /<diff>[\s\S]*no user/);
  assert.ok(!fs.existsSync('/tmp/pwned'));
  const run = get<any>(`SELECT * FROM claude_runs WHERE pr_number = 2`);
  assert.equal(run.mode, 'review');
  assert.equal(run.pr_sha, headSha);
  assert.match(run.comment_url, /issuecomment/);
});

test('each person picks the model, thinking and effort for reviews on their seat', async () => {
  const d = await call('GET', '/api/me/claude-review-prefs', undefined, mia);
  assert.equal(d.json.model, null);
  assert.equal(d.json.defaults.model, 'claude-opus-5-5');
  assert.ok(d.json.models.some((m: any) => m.id === 'claude-sonnet-5-5'));
  assert.equal((await call('PUT', '/api/me/claude-review-prefs', { model: 'gpt-4', thinking: null, effort: null }, mia)).status, 400);
  assert.equal((await call('PUT', '/api/me/claude-review-prefs', { model: null, thinking: 'sometimes', effort: null }, mia)).status, 400);
  const saved = await call('PUT', '/api/me/claude-review-prefs', { model: 'claude-sonnet-5-5', thinking: 'off', effort: 'xhigh' }, mia);
  assert.equal(saved.status, 200);
  const done = runFinished();
  await hook('pull_request', { action: 'opened', number: 5, pull_request: pr(5, 'CORE-1 prefs'), repository });
  assert.equal(await done, 'succeeded');
  assert.equal(seen.options.model, 'claude-sonnet-5-5');
  assert.deepEqual(seen.options.thinking, { type: 'disabled' });
  assert.equal(seen.options.effort, 'xhigh');
  assert.match(prComments(5).at(-1)!, /Sonnet 5\.5, thinking off, xhigh effort/);
  // Back to defaults.
  await call('PUT', '/api/me/claude-review-prefs', { model: null, thinking: null, effort: null }, mia);
});

test('the same commit is not reviewed twice; projects can turn reviews off', async () => {
  const before = prComments(2).length;
  const r = await hook('pull_request', { action: 'reopened', number: 2, pull_request: pr(2, 'CORE-1: validate login'), repository });
  assert.match(r.result, /review duplicate/);
  assert.equal(prComments(2).length, before);

  await call('PATCH', '/api/projects/CORE', { dev_claude_review: false });
  const off = await hook('pull_request', { action: 'opened', number: 3, pull_request: pr(3, 'CORE-1 more'), repository });
  assert.match(off.result, /review disabled/);
  await call('PATCH', '/api/projects/CORE', { dev_claude_review: true });
});

test('review again from the ticket runs on the requester\'s seat', async () => {
  pr(4, 'CORE-1 again');
  await hook('pull_request', { action: 'opened', number: 4, pull_request: pulls.get(4), repository });
  await runFinished();
  const link = (await call('GET', '/api/issues/CORE-1/development')).json.pull_requests.find((p: any) => p.ref === '4');
  assert.equal((await call('POST', `/api/issues/CORE-1/development/links/${link.id}/review`, {})).status, 400, 'owner has no seat');
  const done = runFinished();
  const again = await call('POST', `/api/issues/CORE-1/development/links/${link.id}/review`, {}, mia);
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(await done, 'succeeded');
});

test('a review that fails turns its progress card into the failure, not a second comment', async () => {
  runner.setQueryImplForTests((() => (async function* () { throw new Error('429 rate_limit_error: usage limit reached'); })()) as any);
  const done = runFinished();
  await hook('pull_request', { action: 'opened', number: 6, pull_request: pr(6, 'CORE-1 fails'), repository });
  assert.equal(await done, 'failed');
  const now = prComments(6);
  assert.equal(now.length, 2, 'card + one review comment');
  assert.match(now[1], /^### 🤖 Claude review couldn't run\n\nMia Member's Claude seat is at its usage limit/);
});

test('the read-only guard keeps the reviewer inside the checkout', async () => {
  const root = fs.mkdtempSync(path.join(dir, 'guard-'));
  fs.writeFileSync(path.join(root, 'a.txt'), 'x');
  const guard = readOnlyGuard(root);
  const ask = async (tool: string, input: any) => (await guard(tool, input, { signal: new AbortController().signal } as any))!;
  assert.equal((await ask('Read', { file_path: path.join(root, 'a.txt') })).behavior, 'allow');
  assert.equal((await ask('Read', { file_path: 'a.txt' })).behavior, 'allow');
  assert.equal((await ask('Read', { file_path: '/proc/1/environ' })).behavior, 'deny');
  assert.equal((await ask('Read', { file_path: '../../etc/passwd' })).behavior, 'deny');
  assert.equal((await ask('Grep', { pattern: 'x', path: '/data' })).behavior, 'deny');
  assert.equal((await ask('Glob', { pattern: '/etc/*' })).behavior, 'deny');
  assert.equal((await ask('Glob', { pattern: '../**' })).behavior, 'deny');
  assert.equal((await ask('Bash', { command: 'env' })).behavior, 'deny');
});

test('a push to the PR re-reviews the new head against the previous review, folds the old review, and catches pushes made mid-review', async () => {
  let n = 0;
  const prompts: string[] = [];
  let duringRun: (() => Promise<void>) | null = null;
  runner.setQueryImplForTests((({ prompt }: any) => {
    prompts.push(prompt);
    const i = ++n;
    return (async function* () {
      if (duringRun) { const f = duringRun; duringRun = null; await f(); }
      yield { type: 'result', subtype: 'success', result: `**Summary:** review ${i}.\n\n### Code\n1. **Finding ${i}** (\`login.js:1\`)`, total_cost_usd: 0, num_turns: 1 };
    })();
  }) as any);
  const finished = (count: number) => new Promise<void>((res) => { let k = 0; const off = bus.subscribe((e) => { if (e.type === 'claude.run' && ['succeeded', 'failed', 'cancelled'].includes(e.status) && ++k === count) { off(); res(); } }); });

  // After a review ends it fetches the PR once more to see whether the head moved: wait for that before pushing.
  const settled = async (reviews: number) => {
    const gets = () => calls.filter((c) => c.method === 'GET' && c.url === `/api/v1/repos/${REPO}/pulls/7`).length;
    while (gets() < reviews * 2) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 50));
  };

  let done = finished(1);
  await hook('pull_request', { action: 'opened', number: 7, pull_request: pr(7, 'CORE-1 re-review'), repository });
  await done;
  await settled(1);
  assert.ok(!prompts[0].includes('<previous_review'), 'first review has nothing to compare against');
  const firstReviewId = [...prCommentStore.values()].filter((c) => c.pr === 7).at(-1)!.id;

  // The author pushes a fix: Forgejo sends "synchronized" with the new head.
  const sha2 = pushToPr(7, 'export const login = (u) => { if (!u?.trim()) throw new Error("no user"); return u; };\n');
  pulls.get(7).head.sha = sha2;
  done = finished(1);
  const r = await hook('pull_request', { action: 'synchronized', number: 7, pull_request: pulls.get(7), repository });
  assert.match(r.result, /review queued/);
  await done;
  await settled(2);
  assert.match(prPosted(7).at(-1)!, new RegExp(`^### 🤖 Claude review in progress\\n\\nNew commits since the review of \`${headSha.slice(0, 7)}\`: Claude is re-reviewing commit \`${sha2.slice(0, 7)}\``));
  assert.match(prompts[1], new RegExp(`<previous_review commit="${headSha.slice(0, 7)}">[\\s\\S]*Finding 1[\\s\\S]*</previous_review>`));
  assert.match(prompts[1], new RegExp(`### Since the review of ${headSha.slice(0, 7)}`));
  const now7 = prComments(7);
  const latest = now7.at(-1)!;
  assert.match(latest, /^### 🤖 Claude review\n/);
  assert.match(latest, new RegExp(`Commit \`${sha2.slice(0, 7)}\``));
  const folded = prCommentStore.get(firstReviewId)!.body;
  assert.match(folded, /^### 🤖 Claude review \(outdated\)\n\nNew commits were pushed; superseded by \[the review of `[0-9a-f]{7}`\]\(https:\/\/git\.example\.com\/acme\/core-app\/pulls\/7#issuecomment-\d+\)/);
  assert.match(folded, /<details>[\s\S]*Finding 1[\s\S]*<\/details>/);

  // The same head again (e.g. a re-sent delivery) is not reviewed twice.
  const before = prComments(7).length;
  assert.match((await hook('pull_request', { action: 'synchronized', number: 7, pull_request: pulls.get(7), repository })).result, /review duplicate/);
  assert.equal(prComments(7).length, before);

  // A push while a review is running is turned away as a duplicate, then reviewed once the running review ends.
  let midPush = '';
  duringRun = async () => {
    const sha4 = pushToPr(7, 'export const login = (u) => { if (!u?.trim()) throw new Error("empty user"); return u.trim(); };\n');
    pulls.get(7).head.sha = sha4;
    midPush = (await hook('pull_request', { action: 'synchronized', number: 7, pull_request: pulls.get(7), repository })).result;
  };
  const sha3 = pushToPr(7, 'export const login = (u) => { if (!u?.trim()) throw new Error("empty"); return u; };\n');
  pulls.get(7).head.sha = sha3;
  done = finished(2);
  await hook('pull_request', { action: 'synchronized', number: 7, pull_request: pulls.get(7), repository });
  await done;
  assert.match(midPush, /review duplicate/);
  const runs = get<{ c: number }>(`SELECT COUNT(*) AS c FROM claude_runs WHERE pr_number = 7 AND status = 'succeeded'`)!.c;
  assert.equal(runs, 4);
  assert.equal(get<{ pr_sha: string }>(`SELECT pr_sha FROM claude_runs WHERE pr_number = 7 ORDER BY finished_at DESC LIMIT 1`)!.pr_sha, pulls.get(7).head.sha);
  // Only the newest review is left unfolded.
  assert.equal(prComments(7).filter((c) => c.startsWith('### 🤖 Claude review\n')).length, 1);
});

test('"Re-run review" on the Forgejo page: only from Forgejo\'s origin, on the clicker\'s seat, even for the same commit', async () => {
  pr(8, 'CORE-1 from the PR page');
  await hook('pull_request', { action: 'opened', number: 8, pull_request: pulls.get(8), repository });
  assert.equal(await runFinished(), 'succeeded');
  const FJ = 'https://git.example.com';
  const rerun = async (origin: string, cookie: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/forgejo/pulls/review', payload: { repo: REPO, number: 8 }, headers: { cookie, origin } });
    return { status: res.statusCode, json: JSON.parse(res.body), cors: res.headers['access-control-allow-origin'], creds: res.headers['access-control-allow-credentials'] };
  };
  // Preflight answers Forgejo's origin only.
  const pre = await app.inject({ method: 'OPTIONS', url: '/api/forgejo/pulls/review', headers: { origin: FJ, 'access-control-request-method': 'POST' } });
  assert.equal(pre.statusCode, 204);
  assert.equal(pre.headers['access-control-allow-origin'], FJ);
  const evil = await app.inject({ method: 'OPTIONS', url: '/api/forgejo/pulls/review', headers: { origin: 'https://evil.example.com' } });
  assert.equal(evil.headers['access-control-allow-origin'], undefined);
  assert.equal((await rerun('https://evil.example.com', mia)).status, 403, 'other origins hit the CSRF guard');
  // Other cookie routes stay closed to Forgejo's origin.
  const other = await app.inject({ method: 'POST', url: '/api/issues/CORE-1/comments', payload: { body: 'x' }, headers: { cookie: mia, origin: FJ } });
  assert.equal(other.statusCode, 403);
  assert.equal((await rerun(FJ, '')).status, 401);
  const noSeat = await rerun(FJ, owner);
  assert.equal(noSeat.status, 400, 'owner has no seat');
  assert.equal(noSeat.cors, FJ, 'errors carry CORS headers so the page can show them');
  assert.match(noSeat.json.error, /Claude seat/);
  const done = runFinished();
  const ok = await rerun(FJ, mia);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual(ok.json, { status: 'queued' });
  assert.equal(ok.creds, 'true');
  assert.equal((await rerun(FJ, mia)).status, 409, 'one review at a time');
  assert.equal(await done, 'succeeded');
  assert.equal(get<{ n: number }>(`SELECT count(*) n FROM claude_runs WHERE pr_number = 8 AND status = 'succeeded'`)!.n, 2, 'the same commit again, on request');
  const unlinked = await app.inject({ method: 'POST', url: '/api/forgejo/pulls/review', payload: { repo: REPO, number: 99 }, headers: { cookie: mia, origin: FJ } });
  assert.equal(unlinked.statusCode, 404);
});
