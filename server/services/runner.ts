import fs from 'node:fs';
import path from 'node:path';
import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { all, get, id, insert, now, run, update } from '../db.ts';
import { bus } from '../events.ts';
import { config } from '../config.ts';
import { claudeBotUser, HttpError, type User } from '../auth.ts';
import { addComment, getProject, issueKey, updateIssue, type IssueRow, type ProjectRow } from './issues.ts';
import { anthropicApiKey, claudeModel } from './ai.ts';
import { authedUrl, git, openPullRequest, redact } from './git.ts';
import { executeReview } from './review.ts';

export type RunMode = 'implement' | 'plan' | 'review';

const controllers = new Map<string, AbortController>();
/** Swappable for tests, which exercise the git pipeline with a scripted agent. */
let queryImpl: typeof query = query;
export function setQueryImplForTests(q: typeof query) {
  queryImpl = q;
}
export const getQueryImpl = () => queryImpl;
/** Development only: let runs use the local Claude Code login instead of an API key. */
const devUseClaudeLogin = process.env.TASKLANE_DEV_USE_CLAUDE_LOGIN === '1';
let active = 0;

export const logRun = (runId: string, kind: string, text: string) => log(runId, kind, text);
export const setRunStatus = (runId: string, status: string, patch: Record<string, any> = {}) => setStatus(runId, status, patch);
export const pumpRuns = () => pump();

function log(runId: string, kind: string, text: string) {
  const r = get<{ issue_id: string }>('SELECT issue_id FROM claude_runs WHERE id = ?', [runId]);
  insert('claude_run_events', { run_id: runId, kind, text: redact(text).slice(0, 20000), created_at: now() });
  if (!r) return;
  const issue = get<IssueRow>('SELECT project_id FROM issues WHERE id = ?', [r.issue_id]);
  if (issue) bus.publish({ type: 'claude.event', projectId: issue.project_id, issueId: r.issue_id, runId, kind, text: redact(text).slice(0, 2000) });
}

function setStatus(runId: string, status: string, patch: Record<string, any> = {}) {
  update('claude_runs', runId, { status, ...patch });
  const r = get<{ issue_id: string }>('SELECT issue_id FROM claude_runs WHERE id = ?', [runId])!;
  const issue = get<IssueRow>('SELECT project_id FROM issues WHERE id = ?', [r.issue_id])!;
  bus.publish({ type: 'claude.run', projectId: issue.project_id, issueId: r.issue_id, runId, status });
}

export function enqueueRun(actor: User | null, issue: IssueRow, opts: { mode?: RunMode; instructions?: string } = {}) {
  const project = getProject(issue.project_id)!;
  if (!project.repo_url && !project.repo_path) throw new HttpError(400, 'Configure a repository for this project first (Project settings → Claude)');
  if (!anthropicApiKey() && !devUseClaudeLogin) throw new HttpError(400, 'Claude is not configured: set ANTHROPIC_API_KEY or add a key in Workspace settings');
  const busy = get('SELECT 1 FROM claude_runs WHERE issue_id = ? AND status IN (\'queued\',\'running\')', [issue.id]);
  if (busy) throw new HttpError(409, 'Claude is already working on this issue');
  const runId = id();
  insert('claude_runs', { id: runId, issue_id: issue.id, triggered_by: actor?.id ?? null, status: 'queued', mode: opts.mode ?? 'implement', extra_instructions: opts.instructions ?? '', created_at: now() });
  bus.publish({ type: 'claude.run', projectId: issue.project_id, issueId: issue.id, runId, status: 'queued' });
  setImmediate(pump);
  return runId;
}

export function cancelRun(runId: string) {
  const ctl = controllers.get(runId);
  if (ctl) ctl.abort();
  else if (get('SELECT 1 FROM claude_runs WHERE id = ? AND status = \'queued\'', [runId])) setStatus(runId, 'cancelled', { finished_at: now() });
}

function pump() {
  while (active < config.claudeConcurrency) {
    const next = get<{ id: string }>(`SELECT id FROM claude_runs WHERE status = 'queued' ORDER BY created_at LIMIT 1`);
    if (!next) return;
    active++;
    setStatus(next.id, 'running', { started_at: now() });
    execute(next.id)
      .catch((e) => {
        log(next.id, 'error', String(e?.stack ?? e));
        setStatus(next.id, 'failed', { error: redact(String(e?.message ?? e)), finished_at: now() });
      })
      .finally(() => {
        active--;
        controllers.delete(next.id);
        setImmediate(pump);
      });
  }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** Make sure we have a local clone to create worktrees from. */
async function sourceRepo(project: ProjectRow): Promise<{ dir: string; remote: string | null }> {
  if (project.repo_path) {
    if (!fs.existsSync(path.join(project.repo_path, '.git'))) throw new Error(`repo_path ${project.repo_path} is not a git repository`);
    const remote = await git(project.repo_path, ['remote', 'get-url', 'origin']).catch(() => null);
    return { dir: project.repo_path, remote };
  }
  const dir = path.join(config.reposDir, project.key);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    fs.mkdirSync(config.reposDir, { recursive: true });
    await git(config.reposDir, ['clone', '--no-checkout', authedUrl(project.repo_url!), project.key], { timeoutMs: 20 * 60_000 });
  } else {
    await git(dir, ['remote', 'set-url', 'origin', authedUrl(project.repo_url!)]);
  }
  return { dir, remote: project.repo_url };
}

function buildPrompt(issue: IssueRow, project: ProjectRow, mode: RunMode, extra: string, branch: string) {
  const key = issueKey(issue);
  const comments = all<{ body: string; name: string | null; source: string }>(
    `SELECT c.body, u.name, c.source FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.issue_id = ? ORDER BY c.created_at`,
    [issue.id],
  );
  const children = all<{ number: number; title: string; description: string }>('SELECT number, title, description FROM issues WHERE parent_id = ? ORDER BY number', [issue.id]);
  const parent = issue.parent_id ? get<{ title: string; description: string }>('SELECT title, description FROM issues WHERE id = ?', [issue.parent_id]) : null;
  const labels = all<{ name: string }>('SELECT l.name FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE il.issue_id = ?', [issue.id]).map((l) => l.name);
  const type = issue.type_id ? get<{ name: string }>('SELECT name FROM issue_types WHERE id = ?', [issue.type_id])?.name : null;
  const previous = all<{ summary: string | null; pr_url: string | null }>(
    `SELECT summary, pr_url FROM claude_runs WHERE issue_id = ? AND status = 'succeeded' ORDER BY created_at DESC LIMIT 2`,
    [issue.id],
  );

  const task =
    mode === 'plan'
      ? `Investigate the codebase and write an implementation plan for this issue. Do not modify any files.
Your final message is posted as a comment on the issue, so make it a self-contained markdown plan: affected files, approach, risks, test strategy, open questions.`
      : `Implement this issue in the repository in your working directory (branch \`${branch}\` is already checked out).
1. Explore the relevant code first and follow the repository's existing conventions (read CLAUDE.md / README / CONTRIBUTING if present).
2. Make the change, keeping the diff focused on this issue.
3. Run the project's relevant tests, linters or type checks and fix what you broke.
4. Commit your work with clear messages prefixed with "${key}: ". Do not push; Tasklane pushes the branch and opens the pull request.
5. Finish with a short markdown summary for reviewers: what changed, how you verified it, anything left for a human.
If the issue is ambiguous or blocked, do not guess: make no commits and explain exactly what you need in your final message.`;

  return `You are working on issue ${key} from the Tasklane tracker for project ${project.name}.

<issue key="${key}" type="${type ?? ''}" priority="${issue.priority}" labels="${labels.join(', ')}">
<title>${issue.title}</title>
<description>
${issue.description || '(no description)'}
</description>
${parent ? `<parent_issue title="${parent.title}">\n${parent.description}\n</parent_issue>` : ''}
${children.length ? `<sub_issues>\n${children.map((c) => `- ${project.key}-${c.number}: ${c.title}`).join('\n')}\n</sub_issues>` : ''}
${comments.length ? `<discussion>\n${comments.map((c) => `[${c.name ?? c.source}] ${c.body}`).join('\n---\n')}\n</discussion>` : ''}
${previous.length ? `<previous_claude_runs>\n${previous.map((p) => `${p.pr_url ?? ''}\n${p.summary ?? ''}`).join('\n---\n')}\n</previous_claude_runs>` : ''}
</issue>

${project.claude_instructions ? `<project_instructions>\n${project.claude_instructions}\n</project_instructions>\n` : ''}${extra ? `<additional_instructions_from_${'requester'}>\n${extra}\n</additional_instructions_from_requester>\n` : ''}
${task}`;
}

function describe(msg: SDKMessage): { kind: string; text: string }[] {
  const out: { kind: string; text: string }[] = [];
  if (msg.type === 'assistant' && !msg.parent_tool_use_id) {
    for (const block of msg.message.content) {
      if (block.type === 'text' && block.text.trim()) out.push({ kind: 'text', text: block.text });
      else if (block.type === 'tool_use') {
        const input = block.input as Record<string, any>;
        const detail = input.command ?? input.file_path ?? input.pattern ?? input.path ?? input.url ?? input.description ?? '';
        out.push({ kind: 'tool', text: `${block.name}${detail ? `: ${String(detail).slice(0, 300)}` : ''}` });
      }
    }
  } else if (msg.type === 'system' && msg.subtype === 'init') {
    out.push({ kind: 'system', text: `Session started (model ${msg.model})` });
  }
  return out;
}

async function execute(runId: string) {
  const r = get<{ issue_id: string; mode: RunMode; extra_instructions: string; triggered_by: string | null }>('SELECT * FROM claude_runs WHERE id = ?', [runId])!;
  if (r.mode === 'review') {
    const ctl = new AbortController();
    controllers.set(runId, ctl);
    return executeReview(runId, ctl);
  }
  const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [r.issue_id])!;
  const project = getProject(issue.project_id)!;
  const key = issueKey(issue);
  const bot = claudeBotUser();
  const base = project.default_branch;
  // Re-runs on an issue continue on the branch from the last successful run, so feedback iterates on one PR.
  const prior = get<{ branch: string; pr_url: string | null }>(
    `SELECT branch, pr_url FROM claude_runs WHERE issue_id = ? AND branch IS NOT NULL AND status = 'succeeded' AND mode = 'implement' ORDER BY created_at DESC LIMIT 1`,
    [issue.id],
  );
  const branch = prior?.branch ?? `tasklane/${key.toLowerCase()}-${slug(issue.title)}`;
  const worktree = path.join(config.worktreesDir, runId);
  const ctl = new AbortController();
  controllers.set(runId, ctl);

  log(runId, 'system', `Preparing ${project.repo_url ? redact(project.repo_url) : project.repo_path}`);
  const repo = await sourceRepo(project);
  await git(repo.dir, ['fetch', 'origin', '--prune'], { timeoutMs: 10 * 60_000 }).catch((e) => log(runId, 'system', `fetch failed: ${e.message}`));
  const remoteBranchExists = !!(await git(repo.dir, ['ls-remote', '--heads', 'origin', branch]).catch(() => ''));
  const startPoint = remoteBranchExists ? `origin/${branch}` : `origin/${base}`;
  const hasStart = await git(repo.dir, ['rev-parse', '--verify', startPoint]).then(() => true, () => false);
  await git(repo.dir, ['worktree', 'prune']);
  await git(repo.dir, ['worktree', 'add', '-B', branch, worktree, hasStart ? startPoint : 'HEAD']);
  update('claude_runs', runId, { branch: r.mode === 'implement' ? branch : null });
  log(runId, 'system', `Worktree ready on ${branch} (from ${hasStart ? startPoint : 'HEAD'})`);

  if (r.mode === 'implement') {
    const started = get<{ id: string }>(`SELECT id FROM states WHERE project_id = ? AND category = 'started' ORDER BY position LIMIT 1`, [project.id]);
    const cat = get<{ category: string }>('SELECT category FROM states WHERE id = ?', [issue.state_id])!.category;
    if (started && ['backlog', 'unstarted'].includes(cat)) updateIssue(bot, issue, { state_id: started.id });
  }

  let summary = '';
  let cost: number | null = null;
  let turns: number | null = null;
  let failed: string | null = null;
  try {
    const stream = queryImpl({
      prompt: buildPrompt(issue, project, r.mode, r.extra_instructions, branch),
      options: {
        cwd: worktree,
        model: claudeModel(),
        abortController: ctl,
        maxTurns: config.claudeMaxTurns,
        maxBudgetUsd: config.claudeMaxBudgetUsd,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: 'You run unattended on a server for the Tasklane issue tracker. Nobody can answer questions mid-run; make reasonable decisions and report them.' },
        settingSources: ['project'],
        ...(r.mode === 'plan'
          ? { permissionMode: 'dontAsk' as const, allowedTools: ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(ls:*)'] }
          : { permissionMode: 'bypassPermissions' as const, allowDangerouslySkipPermissions: true }),
        env: { ...process.env, ...(anthropicApiKey() ? { ANTHROPIC_API_KEY: anthropicApiKey()! } : {}), CLAUDE_AGENT_SDK_CLIENT_APP: 'tasklane/0.1.0' },
      },
    });
    for await (const msg of stream) {
      if (msg.type === 'system' && msg.subtype === 'init') update('claude_runs', runId, { session_id: msg.session_id });
      for (const e of describe(msg)) log(runId, e.kind, e.text);
      if (msg.type === 'result') {
        cost = msg.total_cost_usd;
        turns = msg.num_turns;
        if (msg.subtype === 'success') summary = msg.result;
        else failed = `Run ended: ${msg.subtype.replace(/_/g, ' ')}`;
      }
    }
  } catch (e: any) {
    failed = ctl.signal.aborted ? 'cancelled' : String(e?.message ?? e);
  }

  let prUrl: string | null = prior?.pr_url ?? null;
  try {
    if (r.mode === 'implement' && !ctl.signal.aborted) {
      const dirty = await git(worktree, ['status', '--porcelain']);
      if (dirty) {
        await git(worktree, ['add', '-A']);
        await git(worktree, ['-c', 'user.name=Claude (Tasklane)', '-c', 'user.email=claude@tasklane.local', 'commit', '-m', `${key}: ${issue.title}\n\nUncommitted changes left by the Claude run.`]);
      }
      const ahead = Number(await git(worktree, ['rev-list', '--count', `${hasStart ? startPoint : 'HEAD@{1}'}..HEAD`]).catch(() => '0'));
      if (ahead > 0 && repo.remote) {
        log(runId, 'system', `Pushing ${ahead} commit(s) to ${branch}`);
        await git(worktree, ['push', '-u', authedUrl(repo.remote), `HEAD:refs/heads/${branch}`], { timeoutMs: 10 * 60_000 });
        if (!prUrl && project.claude_open_pr) {
          prUrl = await openPullRequest(repo.remote, {
            title: `${key}: ${issue.title}`,
            body: `Implements [${key}](${config.baseUrl}/issue/${key}) — opened by Claude via Tasklane.\n\n${summary}`,
            head: branch,
            base,
          }).catch((e) => {
            log(runId, 'error', `Could not open pull request: ${e.message}`);
            return null;
          });
          if (prUrl) log(runId, 'system', `Pull request: ${prUrl}`);
        }
      } else if (!ahead) {
        log(runId, 'system', 'No commits were produced');
      }
    }
  } finally {
    await git(repo.dir, ['worktree', 'remove', '--force', worktree]).catch(() => fs.rmSync(worktree, { recursive: true, force: true }));
  }

  const status = failed === 'cancelled' ? 'cancelled' : failed ? 'failed' : 'succeeded';
  setStatus(runId, status, { summary, cost_usd: cost, num_turns: turns, pr_url: prUrl, error: failed, finished_at: now() });

  const fresh = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [issue.id])!;
  if (status === 'succeeded') {
    const header = r.mode === 'plan' ? '**Implementation plan**' : prUrl ? `**Pull request:** ${prUrl}` : '**Claude finished** (no pull request was opened)';
    addComment(bot, fresh, `${header}\n\n${summary}`.trim(), 'claude');
    if (r.mode === 'implement' && prUrl && project.claude_done_state_id) updateIssue(bot, fresh, { state_id: project.claude_done_state_id });
  } else if (status === 'failed') {
    addComment(bot, fresh, `**Claude run failed:** ${failed}${summary ? `\n\n${summary}` : ''}`, 'claude');
  }
}

/** Runs that were in flight when the server stopped cannot be resumed. */
export function startRunner() {
  // A review interrupted by a restart just starts over; its progress card on the PR is still waiting for it.
  run(`UPDATE claude_runs SET status = 'queued', started_at = NULL WHERE status = 'running' AND mode = 'review'`);
  setImmediate(pump);
  for (const r of all<{ id: string }>(`SELECT id FROM claude_runs WHERE status = 'running'`)) {
    update('claude_runs', r.id, { status: 'failed', error: 'Server restarted during the run', finished_at: now() });
  }
  // Auto-trigger: adding the project's trigger label (e.g. "claude") to an issue starts a run.
  bus.subscribe((e) => {
    if (e.type !== 'issue.updated' && e.type !== 'issue.created') return;
    if (e.type === 'issue.updated' && !e.changes.some((c) => c.field === 'labels')) return;
    const project = getProject(e.projectId);
    if (!project?.claude_trigger_label_id) return;
    if (!get('SELECT 1 FROM issue_labels WHERE issue_id = ? AND label_id = ?', [e.issueId, project.claude_trigger_label_id])) return;
    if (e.type === 'issue.updated') {
      const c = e.changes.find((x) => x.field === 'labels')!;
      if ((c.old ?? '').split(',').includes(project.claude_trigger_label_id)) return;
    }
    const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [e.issueId]);
    const actor = e.actorId ? get<User>('SELECT * FROM users WHERE id = ?', [e.actorId]) : null;
    if (issue && !issue.intake_status?.match(/pending|declined/)) {
      try {
        enqueueRun(actor ?? null, issue);
      } catch (err: any) {
        addComment(claudeBotUser(), issue, `Could not start Claude: ${err.message}`, 'claude');
      }
    }
  });
  setImmediate(pump);
}
