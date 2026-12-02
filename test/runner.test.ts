import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-runner-'));
process.env.TASKLANE_DATA_DIR = path.join(dir, 'data');
process.env.LOG_LEVEL = 'silent';
process.env.ANTHROPIC_API_KEY = 'test-key-not-used';
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// A bare "remote" with one commit on main.
const remote = path.join(dir, 'remote.git');
sh(dir, 'init', '-q', '--bare', remote);
const seed = path.join(dir, 'seed');
sh(dir, 'clone', '-q', remote, seed);
fs.writeFileSync(path.join(seed, 'math.js'), 'export const sub = (a, b) => a - b;\n');
sh(seed, 'checkout', '-q', '-b', 'main');
sh(seed, 'add', '-A');
sh(seed, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
sh(seed, 'push', '-q', 'origin', 'main');

const { buildApp } = await import('../server/index.ts');
const runner = await import('../server/services/runner.ts');
const { bus } = await import('../server/events.ts');

let seenOptions: any = null;
// Scripted agent: edits a file in its cwd (leaving it uncommitted) and reports success.
runner.setQueryImplForTests((({ options }: any) => {
  seenOptions = options;
  return (async function* () {
    yield { type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's1' };
    fs.appendFileSync(path.join(options.cwd, 'math.js'), 'export const add = (a, b) => a + b;\n');
    yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'math.js' } }, { type: 'text', text: 'Added add().' }] } };
    yield { type: 'result', subtype: 'success', result: 'Added `add(a, b)` to math.js.', total_cost_usd: 0.12, num_turns: 3 };
  })();
}) as any);

const app = await buildApp();
runner.startRunner();

test('claude run: worktree → agent → commit → push → comment → state', async () => {
  const inj = async (method: string, url: string, payload?: any, cookie = '') => {
    const r = await app.inject({ method: method as any, url, payload, headers: cookie ? { cookie } : {} });
    return { r, j: r.body ? JSON.parse(r.body) : null };
  };
  const s = await inj('POST', '/api/auth/setup', { name: 'Owner', email: 'o@x.test', password: 'password123' });
  const cookie = String(s.r.headers['set-cookie']).split(';')[0];
  await inj('POST', '/api/projects', { name: 'Demo', key: 'DEMO' }, cookie);
  const proj = (await inj('GET', '/api/projects/DEMO', undefined, cookie)).j;
  const review = proj.states.find((x: any) => x.name === 'In Review');
  await inj('PATCH', '/api/projects/DEMO', { repo_url: remote, default_branch: 'main', claude_done_state_id: review.id }, cookie);
  await inj('POST', '/api/projects/DEMO/issues', { title: 'Add an add function' }, cookie);

  const done = new Promise<string>((res) => bus.subscribe((e) => e.type === 'claude.run' && ['succeeded', 'failed'].includes(e.status) && res(e.status)));
  const run = await inj('POST', '/api/issues/DEMO-1/claude/runs', { mode: 'implement', instructions: 'keep it tiny' }, cookie);
  assert.equal(run.r.statusCode, 200, run.r.body);
  assert.equal(await done, 'succeeded');

  const r = (await inj('GET', `/api/claude/runs/${run.j.runId}`, undefined, cookie)).j;
  assert.equal(r.branch, 'tasklane/demo-1-add-an-add-function');
  assert.equal(r.cost_usd, 0.12);
  assert.ok(r.events.some((e: any) => e.kind === 'tool' && e.text.startsWith('Edit')));
  assert.equal(seenOptions.permissionMode, 'bypassPermissions');
  assert.match(seenOptions.systemPrompt.append, /unattended/);

  // The leftover edit was committed and the branch pushed to the remote.
  const log = sh(remote, 'log', '--format=%s', r.branch);
  assert.match(log, /^DEMO-1: Add an add function/);
  assert.match(sh(remote, 'show', `${r.branch}:math.js`), /add = /);

  const issue = (await inj('GET', '/api/issues/DEMO-1', undefined, cookie)).j;
  assert.equal(issue.state.name, 'In Progress'); // no PR host for a local remote, so it stays in progress
  const tl = (await inj('GET', '/api/issues/DEMO-1/timeline', undefined, cookie)).j;
  assert.ok(tl.some((t: any) => t.item === 'comment' && t.body.includes('Added `add(a, b)`')));

  // Worktree was cleaned up.
  assert.equal(fs.readdirSync(path.join(dir, 'data', 'worktrees')).length, 0);
});
