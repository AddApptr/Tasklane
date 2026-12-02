// Forgejo integration: links branches, commits and pull requests to issues by their key (e.g. CORE-977),
// moves issues through the workflow as pull requests open, merge and close, and lets people (and the MCP
// tools) create or link a feature branch from an issue.
//
// Data flows in two ways:
//  - live: a Forgejo *system* webhook (every repo) posts create/delete/push/pull_request events to
//    POST /api/webhooks/forgejo (routes/forgejo.ts → handleForgejoEvent).
//  - backfill: syncForgejo() walks every repo the bot can see. Branches and commit messages come from a
//    commits-only partial clone per repo (--filter=tree:0, no file contents); pull requests from the API.
//    It also runs every few hours as a safety net for missed deliveries.
//
// Nothing here uses AI. Only keys of issues that exist are linked.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { all, get, getSetting, id, insert, now, run, setSetting, update } from '../db.ts';
import { bus } from '../events.ts';
import { HttpError, type User } from '../auth.ts';
import { git, redact } from './git.ts';
import { getIssue, issueKey, updateIssue, type IssueRow, type ProjectRow } from './issues.ts';
import { requestReview } from './review.ts';

// ---------- configuration ----------

export const forgejoUrl = () => (process.env.FORGEJO_URL || getSetting('forgejo_url') || '').replace(/\/+$/, '') || null;
export const forgejoToken = () => process.env.FORGEJO_TOKEN || getSetting('forgejo_token') || null;
export const forgejoWebhookSecret = () => process.env.FORGEJO_WEBHOOK_SECRET || getSetting('forgejo_webhook_secret') || null;
/**
 * Forgejo's public origin (what browsers see, e.g. https://git.example.com): FORGEJO_PUBLIC_URL, else the origin of
 * the repositories' html_url. Only this origin may call the routes Forgejo's pages use (CORS + CSRF guard).
 */
export function forgejoPublicOrigin(): string | null {
  const u = process.env.FORGEJO_PUBLIC_URL || get<{ html_url: string }>(`SELECT html_url FROM dev_repos WHERE html_url LIKE 'http%' LIMIT 1`)?.html_url;
  try {
    return u ? new URL(u).origin : null;
  } catch {
    return null;
  }
}
export const forgejoConfigured = () => !!(forgejoUrl() && forgejoToken());
/** Where git clones from. Defaults to FORGEJO_URL; tests point it at local bare repos. */
export const gitBase = () => (process.env.TASKLANE_FORGEJO_GIT_BASE || forgejoUrl() || '').replace(/\/+$/, '');
const mirrorsDir = () => path.join(config.dataDir, 'forgejo-mirrors');

export class ForgejoError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Call the Forgejo REST API (v1) as the bot. */
export async function fj<T = any>(method: string, apiPath: string, body?: unknown): Promise<T> {
  const base = forgejoUrl();
  const token = forgejoToken();
  if (!base || !token) throw new HttpError(400, 'Forgejo is not configured: set FORGEJO_URL and FORGEJO_TOKEN (Settings → Integrations)');
  const res = await fetch(`${base}/api/v1${apiPath}`, {
    method,
    headers: { authorization: `token ${token}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) throw new ForgejoError(res.status, `Forgejo ${method} ${apiPath.split('?')[0]}: ${json?.message ?? res.status}`);
  return json as T;
}

/** Call the Forgejo API for a plain-text resource (e.g. a pull request's .diff). */
export async function fjText(apiPath: string, maxBytes = 2_000_000): Promise<string> {
  const base = forgejoUrl();
  const token = forgejoToken();
  if (!base || !token) throw new HttpError(400, 'Forgejo is not configured');
  const res = await fetch(`${base}/api/v1${apiPath}`, { headers: { authorization: `token ${token}` }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new ForgejoError(res.status, `Forgejo GET ${apiPath}: ${res.status}`);
  const text = await res.text();
  return text.length > maxBytes ? text.slice(0, maxBytes) : text;
}

/** All pages of a list endpoint (Forgejo caps `limit` at 50). */
async function fjAll<T = any>(apiPath: string, max = 5000): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; out.length < max; page++) {
    const sep = apiPath.includes('?') ? '&' : '?';
    const res = await fj<any>('GET', `${apiPath}${sep}limit=50&page=${page}`);
    const rows: T[] = Array.isArray(res) ? res : (res?.data ?? []);
    out.push(...rows);
    if (rows.length < 50) break;
  }
  return out;
}

let botLogin: string | null = null;
export async function botAuthHeader(): Promise<string> {
  if (!botLogin) botLogin = (await fj<{ login: string }>('GET', '/user')).login;
  return 'Basic ' + Buffer.from(`${botLogin}:${forgejoToken()}`).toString('base64');
}

// ---------- matching issue keys ----------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function projectKeys(): string[] {
  return all<{ key: string }>('SELECT key FROM projects WHERE source_project_ids IS NULL ORDER BY length(key) DESC').map((p) => p.key);
}

/**
 * Issue keys mentioned in `text`: `CORE-977`, `core-977`, `CORE_977`, inside branch names like
 * `feature/CORE-977-login`. The number must end there (CORE-977 does not match CORE-9771) and the key must not
 * be the tail of a longer word (XCORE-977). Only issues that exist are returned.
 */
export function findIssues(text: string | null | undefined): IssueRow[] {
  if (!text) return [];
  const keys = projectKeys();
  if (!keys.length) return [];
  const re = new RegExp(`(?<![A-Za-z0-9])(${keys.map(escapeRe).join('|')})[-_](\\d+)(?!\\d)`, 'gi');
  const seen = new Map<string, IssueRow>();
  for (const m of text.matchAll(re)) {
    const k = `${m[1].toUpperCase()}-${Number(m[2])}`;
    if (seen.has(k)) continue;
    const issue = getIssue(k);
    if (issue) seen.set(k, issue);
  }
  return [...seen.values()];
}

/** Merge commits repeat what their PR already says; they are not linked. */
const isMergeMessage = (msg: string) => /^Merge (pull request|branch|remote-tracking branch|tag)\b/.test(msg);

// ---------- links ----------

export type LinkKind = 'branch' | 'commit' | 'pr';
export interface DevLinkRow {
  id: string;
  issue_id: string;
  kind: LinkKind;
  repo: string;
  ref: string;
  title: string;
  url: string | null;
  author_name: string | null;
  author_email: string | null;
  state: string | null;
  head: string | null;
  base: string | null;
  sha: string | null;
  occurred_at: string | null;
  source: 'auto' | 'manual';
  dismissed: number;
  extra: string | null;
  created_at: string;
  updated_at: string;
}

type LinkFields = Partial<Pick<DevLinkRow, 'title' | 'url' | 'author_name' | 'author_email' | 'state' | 'head' | 'base' | 'sha' | 'occurred_at'>>;

/**
 * Create or refresh a link. Returns true when the link is new. Links someone removed by hand (dismissed) stay
 * removed for automatic matching; linking by hand brings them back.
 */
export function upsertLink(issue: IssueRow, kind: LinkKind, repo: string, ref: string, fields: LinkFields, source: 'auto' | 'manual' = 'auto'): boolean {
  const cur = get<DevLinkRow>('SELECT * FROM dev_links WHERE issue_id = ? AND kind = ? AND repo = ? COLLATE NOCASE AND ref = ?', [issue.id, kind, repo, ref]);
  const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  if (cur) {
    const patch: Record<string, any> = { ...clean, updated_at: now() };
    if (source === 'manual') Object.assign(patch, { dismissed: 0, source: 'manual' });
    update('dev_links', cur.id, patch);
    // A hidden link that is linked again by hand counts as new; everything else is a refresh.
    return source === 'manual' && !!cur.dismissed;
  }
  insert('dev_links', { id: id(), issue_id: issue.id, kind, repo, ref, title: '', ...clean, source, dismissed: 0, created_at: now(), updated_at: now() });
  return true;
}

const changed = new Set<string>();
let flushTimer: NodeJS.Timeout | null = null;
/** Tell open issue pages to refetch their development panel (batched). */
function touch(issue: IssueRow) {
  changed.add(`${issue.project_id}|${issue.id}`);
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    for (const k of changed) {
      const [projectId, issueId] = k.split('|');
      bus.publish({ type: 'dev.updated', projectId, issueId });
    }
    changed.clear();
  }, 200);
  flushTimer.unref?.();
}

export function devLinksFor(issueId: string) {
  const rows = all<DevLinkRow>('SELECT * FROM dev_links WHERE issue_id = ? AND dismissed = 0 ORDER BY COALESCE(occurred_at, created_at) DESC', [issueId]);
  const strip = ({ issue_id, dismissed, extra, ...r }: DevLinkRow) => r;
  return {
    pull_requests: rows.filter((r) => r.kind === 'pr').map(strip),
    branches: rows.filter((r) => r.kind === 'branch').map(strip),
    commits: rows.filter((r) => r.kind === 'commit').map(strip),
  };
}

// ---------- the "Forgejo" actor ----------

const USER_COLS = 'id, email, name, role, color, avatar_url, slack_user_id, active, is_bot';
/** System user that authors automatic state changes, so the activity log says where they came from. */
export function forgejoBotUser(): User {
  let bot = get<User>(`SELECT ${USER_COLS} FROM users WHERE is_bot = 1 AND email = 'forgejo@tasklane.local'`);
  if (!bot) {
    insert('users', { id: id(), email: 'forgejo@tasklane.local', name: 'Forgejo', role: 'member', color: '#fb923c', is_bot: 1, active: 1, created_at: now() });
    bot = get<User>(`SELECT ${USER_COLS} FROM users WHERE is_bot = 1 AND email = 'forgejo@tasklane.local'`)!;
  }
  return bot;
}

// ---------- workflow: pull request → issue state ----------

type PrEvent = 'opened' | 'merged' | 'closed';

/**
 * Move the issue when one of its pull requests opens, merges or closes, per the project's mapping
 * (Project settings → Forgejo). Issues that are Done/Cancelled are never moved, and an issue with another
 * pull request still open stays in review.
 */
export function applyPrTransition(issue: IssueRow, ev: PrEvent, prRepo: string, prNumber: string) {
  const project = get<ProjectRow & { dev_sync_states: number; dev_state_pr_opened_id: string | null; dev_state_pr_merged_id: string | null; dev_state_pr_closed_id: string | null }>(
    'SELECT * FROM projects WHERE id = ?',
    [issue.project_id],
  );
  if (!project || !project.dev_sync_states) return;
  const fresh = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [issue.id]);
  if (!fresh || fresh.archived_at) return;
  const cat = get<{ category: string }>('SELECT category FROM states WHERE id = ?', [fresh.state_id])?.category;
  if (cat === 'completed' || cat === 'cancelled') return;
  const otherPrs = all<{ state: string }>(
    `SELECT state FROM dev_links WHERE issue_id = ? AND kind = 'pr' AND dismissed = 0 AND NOT (repo = ? COLLATE NOCASE AND ref = ?)`,
    [issue.id, prRepo, prNumber],
  );
  const otherOpen = otherPrs.some((p) => p.state === 'open');
  let target: string | null = null;
  if (ev === 'opened') target = project.dev_state_pr_opened_id;
  else if (ev === 'merged') target = otherOpen ? null : project.dev_state_pr_merged_id;
  else if (ev === 'closed') {
    // Only undo "in review": a closed PR says nothing about an issue someone already moved elsewhere.
    const merged = otherPrs.some((p) => p.state === 'merged');
    target = !otherOpen && !merged && fresh.state_id === project.dev_state_pr_opened_id ? project.dev_state_pr_closed_id : null;
  }
  if (!target || target === fresh.state_id) return;
  if (!get('SELECT 1 FROM states WHERE id = ? AND project_id = ?', [target, fresh.project_id])) return;
  updateIssue(forgejoBotUser(), fresh, { state_id: target });
}

// ---------- event handling ----------

interface FjRepo {
  full_name: string;
  html_url: string;
  default_branch?: string | null;
}
interface FjCommit {
  id: string;
  message: string;
  url?: string;
  timestamp?: string;
  author?: { name?: string; email?: string };
}
interface FjPull {
  number: number;
  title: string;
  html_url: string;
  state: 'open' | 'closed';
  merged?: boolean;
  merged_at?: string | null;
  updated_at?: string;
  created_at?: string;
  user?: { login?: string; full_name?: string; email?: string };
  head?: { ref?: string; sha?: string };
  base?: { ref?: string };
}

const branchUrl = (repo: FjRepo, branch: string) => `${repo.html_url}/src/branch/${branch.split('/').map(encodeURIComponent).join('/')}`;
const commitUrl = (repo: FjRepo, sha: string) => `${repo.html_url}/commit/${sha}`;
const prState = (pr: FjPull) => (pr.merged || pr.merged_at ? 'merged' : pr.state);
const subject = (msg: string) => msg.split('\n')[0].trim().slice(0, 300);

function linkBranch(repo: FjRepo, branch: string, sha: string | null, at: string | null): IssueRow[] {
  const issues = findIssues(branch);
  for (const issue of issues) {
    upsertLink(issue, 'branch', repo.full_name, branch, { title: branch, url: branchUrl(repo, branch), sha: sha ?? undefined, occurred_at: at ?? undefined });
    touch(issue);
  }
  return issues;
}

function linkCommit(repo: FjRepo, c: FjCommit, branch: string | null) {
  if (isMergeMessage(c.message)) return;
  for (const issue of findIssues(c.message)) {
    upsertLink(issue, 'commit', repo.full_name, c.id, {
      title: subject(c.message),
      url: c.url || commitUrl(repo, c.id),
      author_name: c.author?.name ?? null,
      author_email: c.author?.email ?? null,
      occurred_at: c.timestamp ?? null,
      head: branch,
      sha: c.id,
    });
    touch(issue);
  }
}

/** Link a PR to the issues named in its title or source branch (not the body: "see also CORE-1" must not move CORE-1). */
function linkPull(repo: FjRepo, pr: FjPull): { issue: IssueRow; isNew: boolean }[] {
  const issues = findIssues(`${pr.title}\n${pr.head?.ref ?? ''}`);
  const out: { issue: IssueRow; isNew: boolean }[] = [];
  for (const issue of issues) {
    const isNew = upsertLink(issue, 'pr', repo.full_name, String(pr.number), {
      title: pr.title,
      url: pr.html_url,
      state: prState(pr),
      head: pr.head?.ref ?? null,
      base: pr.base?.ref ?? null,
      sha: pr.head?.sha ?? null,
      author_name: pr.user?.full_name || pr.user?.login || null,
      author_email: pr.user?.email || null,
      occurred_at: pr.updated_at ?? pr.created_at ?? null,
    });
    out.push({ issue, isNew });
    touch(issue);
  }
  return out;
}

/** One comment per PR listing its linked issues, so reviewers get to the ticket in one click. */
async function postTicketCard(repo: FjRepo, pr: FjPull) {
  const links = all<DevLinkRow & { issue_title: string }>(
    `SELECT l.*, i.title AS issue_title FROM dev_links l JOIN issues i ON i.id = l.issue_id
      WHERE l.kind = 'pr' AND l.repo = ? COLLATE NOCASE AND l.ref = ? AND l.dismissed = 0`,
    [repo.full_name, String(pr.number)],
  );
  if (!links.length || links.some((l) => l.extra && JSON.parse(l.extra).carded)) return;
  for (const l of links) update('dev_links', l.id, { extra: { carded: true } });
  const lines = links.map((l) => {
    const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [l.issue_id])!;
    const key = issueKey(issue);
    return `- [**${key}** · ${l.issue_title.replace(/[[\]]/g, '')}](${config.baseUrl}/issue/${key})`;
  });
  const body = `🔗 **Tasklane** — this pull request is linked to:\n\n${lines.join('\n')}`;
  try {
    await fj('POST', `/repos/${repo.full_name}/issues/${pr.number}/comments`, { body });
  } catch (e) {
    for (const l of links) update('dev_links', l.id, { extra: null });
    console.error('[forgejo] ticket card comment failed:', (e as Error).message);
  }
}

/**
 * Handle one webhook delivery. `event` is the X-Forgejo-Event header (create, delete, push, pull_request, …).
 * Returns a short description of what happened, for the delivery log in Forgejo.
 */
export async function handleForgejoEvent(event: string, p: any): Promise<string> {
  const repo: FjRepo | undefined = p?.repository?.full_name ? { full_name: p.repository.full_name, html_url: p.repository.html_url, default_branch: p.repository.default_branch } : undefined;
  if (!repo) return 'ignored: no repository';
  upsertRepo(repo, !!p.repository.archived);

  // Forgejo sends the short name for branches pushed with git but the full ref for ones created through the API.
  if ((event === 'create' || event === 'delete') && typeof p.ref === 'string') p = { ...p, ref: p.ref.replace(/^refs\/heads\//, '') };
  if (event === 'create' && p.ref_type === 'branch') {
    const n = linkBranch(repo, p.ref, p.sha ?? null, now()).length;
    return `branch ${p.ref}: ${n} issue(s)`;
  }
  if (event === 'delete' && p.ref_type === 'branch') {
    const gone = all<DevLinkRow>(`SELECT * FROM dev_links WHERE kind = 'branch' AND repo = ? COLLATE NOCASE AND ref = ?`, [repo.full_name, p.ref]);
    run(`DELETE FROM dev_links WHERE kind = 'branch' AND repo = ? COLLATE NOCASE AND ref = ?`, [repo.full_name, p.ref]);
    for (const l of gone) {
      const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [l.issue_id]);
      if (issue) touch(issue);
    }
    return `branch ${p.ref} deleted: ${gone.length} link(s) removed`;
  }
  if (event === 'push') {
    const ref: string = p.ref ?? '';
    if (!ref.startsWith('refs/heads/')) return 'ignored: not a branch push';
    const branch = ref.slice('refs/heads/'.length);
    if (/^0+$/.test(p.after ?? '')) return 'ignored: branch deletion push';
    const head: FjCommit | undefined = p.head_commit ?? p.commits?.at(-1);
    linkBranch(repo, branch, p.after ?? head?.id ?? null, head?.timestamp ?? now());
    // Branch links also refresh their head on pushes to branches that were linked by hand.
    run(`UPDATE dev_links SET sha = ?, occurred_at = ?, updated_at = ? WHERE kind = 'branch' AND repo = ? COLLATE NOCASE AND ref = ?`, [
      p.after ?? null,
      head?.timestamp ?? now(),
      now(),
      repo.full_name,
      branch,
    ]);
    for (const c of (p.commits ?? []) as FjCommit[]) linkCommit(repo, c, branch);
    return `push ${branch}: ${(p.commits ?? []).length} commit(s)`;
  }
  if (event === 'pull_request') {
    const pr: FjPull = p.pull_request;
    if (!pr) return 'ignored: no pull_request';
    const action: string = p.action ?? '';
    const results = linkPull(repo, pr);
    const st = prState(pr);
    for (const { issue, isNew } of results) {
      if (st === 'merged' && action === 'closed') applyPrTransition(issue, 'merged', repo.full_name, String(pr.number));
      else if (st === 'closed' && action === 'closed') applyPrTransition(issue, 'closed', repo.full_name, String(pr.number));
      else if (st === 'open' && (action === 'opened' || action === 'reopened' || isNew)) applyPrTransition(issue, 'opened', repo.full_name, String(pr.number));
    }
    let review = '';
    if (results.length && st === 'open') {
      await postTicketCard(repo, pr);
      // Claude review right after the ticket card, on PR creation (or when the PR first gets linked to a ticket),
      // and again on every push to the PR ("synchronized"); the same commit is never reviewed twice.
      if (action === 'opened' || action === 'reopened' || action === 'synchronized' || results.some((x) => x.isNew)) {
        review = await requestReview(repo, pr, results.map((x) => x.issue), { auto: true }).catch((e) => `error: ${(e as Error).message}`);
      }
    }
    return `pull request #${pr.number} ${action}: ${results.length} issue(s)${review ? `, review ${review}` : ''}`;
  }
  return `ignored: ${event}`;
}

// ---------- repos ----------

function upsertRepo(r: FjRepo, archived = false) {
  run(
    `INSERT INTO dev_repos (full_name, html_url, default_branch, archived, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(full_name) DO UPDATE SET html_url = excluded.html_url, default_branch = COALESCE(excluded.default_branch, dev_repos.default_branch), archived = excluded.archived, updated_at = excluded.updated_at`,
    [r.full_name, r.html_url, r.default_branch ?? null, archived ? 1 : 0, now()],
  );
}

export async function refreshRepos() {
  const repos = await fjAll<any>('/repos/search?sort=alpha');
  const names = new Set<string>();
  for (const r of repos) {
    names.add(r.full_name.toLowerCase());
    upsertRepo({ full_name: r.full_name, html_url: r.html_url, default_branch: r.default_branch }, !!r.archived);
  }
  for (const r of all<{ full_name: string }>('SELECT full_name FROM dev_repos')) if (!names.has(r.full_name.toLowerCase())) run('DELETE FROM dev_repos WHERE full_name = ?', [r.full_name]);
  return repos as { full_name: string; html_url: string; default_branch: string; archived: boolean; empty: boolean; mirror: boolean }[];
}

export function listRepos(q?: string) {
  const like = `%${(q ?? '').trim()}%`;
  return all<{ full_name: string; html_url: string; default_branch: string | null; archived: number }>(
    'SELECT full_name, html_url, default_branch, archived FROM dev_repos WHERE full_name LIKE ? ORDER BY archived, full_name LIMIT 200',
    [like],
  );
}

export function requireRepo(fullName: string) {
  const r = get<{ full_name: string; html_url: string; default_branch: string | null }>('SELECT full_name, html_url, default_branch FROM dev_repos WHERE full_name = ? COLLATE NOCASE', [fullName]);
  if (!r) throw new HttpError(404, `Unknown repository ${fullName}`);
  return r;
}

export async function listBranches(fullName: string, q?: string) {
  const r = requireRepo(fullName);
  const branches = await fjAll<any>(`/repos/${r.full_name}/branches`, 1000);
  const needle = (q ?? '').toLowerCase();
  return branches
    .filter((b) => !needle || b.name.toLowerCase().includes(needle))
    .map((b) => ({ name: b.name, sha: b.commit?.id ?? null, updated_at: b.commit?.timestamp ?? null, message: subject(b.commit?.message ?? '') }))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

const slugify = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

export const defaultBranchName = (issue: IssueRow) => `feature/${issueKey(issue)}-${slugify(issue.title)}`.replace(/-$/, '');

/** Create a branch on Forgejo for the issue and link it. */
export async function createBranchForIssue(issue: IssueRow, opts: { repo: string; base?: string | null; name?: string | null }) {
  const r = requireRepo(opts.repo);
  const name = (opts.name?.trim() || defaultBranchName(issue)).replace(/^refs\/heads\//, '');
  if (!/^[A-Za-z0-9._/-]+$/.test(name) || name.includes('..') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.lock')) throw new HttpError(400, `Invalid branch name: ${name}`);
  const base = opts.base?.trim() || r.default_branch || 'main';
  let b: any;
  try {
    b = await fj('POST', `/repos/${r.full_name}/branches`, { new_branch_name: name, old_ref_name: base });
  } catch (e) {
    if (e instanceof ForgejoError && e.status === 409) throw new HttpError(409, `Branch ${name} already exists in ${r.full_name}; link it instead`);
    if (e instanceof ForgejoError && e.status === 404) throw new HttpError(400, `Base branch ${base} not found in ${r.full_name}`);
    throw e;
  }
  upsertLink(issue, 'branch', r.full_name, name, { title: name, url: branchUrl(r, name), sha: b?.commit?.id ?? null, occurred_at: now(), base }, 'manual');
  touch(issue);
  return { repo: r.full_name, branch: name, base, url: branchUrl(r, name) };
}

/** Link an existing branch (any name) to the issue, plus its open or merged pull requests. */
export async function linkExistingBranch(issue: IssueRow, opts: { repo: string; branch: string }) {
  const r = requireRepo(opts.repo);
  let b: any;
  try {
    b = await fj('GET', `/repos/${r.full_name}/branches/${opts.branch.split('/').map(encodeURIComponent).join('/')}`);
  } catch (e) {
    if (e instanceof ForgejoError && e.status === 404) throw new HttpError(404, `Branch ${opts.branch} not found in ${r.full_name}`);
    throw e;
  }
  upsertLink(issue, 'branch', r.full_name, b.name, { title: b.name, url: branchUrl(r, b.name), sha: b.commit?.id ?? null, occurred_at: b.commit?.timestamp ?? null }, 'manual');
  // Pull requests from that branch belong to the issue too, even when their title doesn't name it.
  const pulls = await fjAll<FjPull>(`/repos/${r.full_name}/pulls?state=all&sort=recentupdate`, 200).catch(() => []);
  for (const pr of pulls.filter((x) => x.head?.ref === b.name)) {
    upsertLink(issue, 'pr', r.full_name, String(pr.number), {
      title: pr.title, url: pr.html_url, state: prState(pr), head: pr.head?.ref ?? null, base: pr.base?.ref ?? null, sha: pr.head?.sha ?? null,
      author_name: pr.user?.full_name || pr.user?.login || null, author_email: pr.user?.email || null, occurred_at: pr.updated_at ?? null,
    }, 'manual');
  }
  touch(issue);
  return { repo: r.full_name, branch: b.name, url: branchUrl(r, b.name) };
}

/** Remove a link. Automatic links are hidden rather than deleted so the next sync doesn't bring them back. */
export function removeLink(issue: IssueRow, linkId: string) {
  const l = get<DevLinkRow>('SELECT * FROM dev_links WHERE id = ? AND issue_id = ?', [linkId, issue.id]);
  if (!l) throw new HttpError(404, 'Link not found');
  update('dev_links', l.id, { dismissed: 1, updated_at: now() });
  touch(issue);
}

// ---------- backfill ----------

export interface SyncStatus {
  running: boolean;
  started_at: string | null;
  finished_at: string | null;
  repos_done: number;
  repos_total: number;
  current: string | null;
  error: string | null;
  errors: string[];
}
const status: SyncStatus = { running: false, started_at: null, finished_at: null, repos_done: 0, repos_total: 0, current: null, error: null, errors: [] };
export const syncStatus = (): SyncStatus & { last_sync: string | null } => ({ ...status, last_sync: getSetting('forgejo_last_sync') });

async function mirror(fullName: string): Promise<string> {
  const dir = path.join(mirrorsDir(), ...fullName.toLowerCase().split('/')) + '.git';
  const remote = `${gitBase()}/${fullName}.git`;
  const auth = remote.startsWith('http') ? ['-c', `http.extraHeader=Authorization: ${await botAuthHeader()}`] : [];
  if (!fs.existsSync(path.join(dir, 'HEAD'))) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.rmSync(dir, { recursive: true, force: true });
    await git(path.dirname(dir), [...auth, 'clone', '-q', '--bare', '--filter=tree:0', remote, dir], { timeoutMs: 10 * 60_000 });
  } else {
    await git(dir, ['remote', 'set-url', 'origin', remote]);
    await git(dir, [...auth, 'fetch', '-q', '--prune', '--filter=tree:0', 'origin', '+refs/heads/*:refs/heads/*'], { timeoutMs: 10 * 60_000 });
  }
  return dir;
}

/**
 * Read-only git in a mirror. The mirror has commits but no trees or files, so nothing may trigger a lazy fetch of
 * a missing object (it would go out without credentials and fail): no lazy fetching at all, and no mailmap, which
 * `git log` in a bare repository otherwise reads from HEAD:.mailmap.
 */
const mirrorGit = (dir: string, args: string[]) =>
  git(dir, ['-c', 'log.mailmap=false', '-c', 'mailmap.blob=', ...args], { timeoutMs: 5 * 60_000, env: { GIT_NO_LAZY_FETCH: '1' } });

async function syncRepo(r: { full_name: string; html_url: string; default_branch: string; empty: boolean }) {
  const repo: FjRepo = { full_name: r.full_name, html_url: r.html_url, default_branch: r.default_branch };
  const keys = projectKeys();
  const errors: string[] = [];
  if (!r.empty && keys.length) {
    try {
      await syncRepoGit(repo, keys);
    } catch (e) {
      errors.push(`git: ${redact((e as Error).message).split('\n').filter((l) => l.startsWith('fatal') || l.startsWith('error')).join(' ') || redact((e as Error).message).slice(0, 200)}`);
    }
  }
  // Pull requests (all states). Backfill links them but never moves issues: history is not news.
  try {
    const pulls = await fjAll<FjPull>(`/repos/${r.full_name}/pulls?state=all&sort=recentupdate`, 2000);
    for (const pr of pulls) linkPull(repo, pr);
  } catch (e) {
    errors.push(`pull requests: ${(e as Error).message}`);
  }
  if (errors.length) throw new Error(errors.join('; '));
}

async function syncRepoGit(repo: FjRepo, keys: string[]) {
  const dir = await mirror(repo.full_name);
  // Branches: link the ones that name an issue; drop links to branches that are gone.
  const refs = (await mirrorGit(dir, ['for-each-ref', 'refs/heads', '--format=%(refname:short)%1f%(objectname)%1f%(committerdate:iso-strict)'])).split('\n').filter(Boolean);
  const names = new Set<string>();
  for (const line of refs) {
    const [name, sha, at] = line.split('\x1f');
    names.add(name);
    linkBranch(repo, name, sha, at || null);
  }
  for (const l of all<DevLinkRow>(`SELECT * FROM dev_links WHERE kind = 'branch' AND repo = ? COLLATE NOCASE`, [repo.full_name])) {
    if (names.has(l.ref)) continue;
    run('DELETE FROM dev_links WHERE id = ?', [l.id]);
    const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [l.issue_id]);
    if (issue) touch(issue);
  }
  if (!refs.length) return;
  // Commits whose message names an issue, on any branch. git narrows it down, findIssues() decides.
  const grep = `(^|[^A-Za-z0-9])(${keys.map(escapeRe).join('|')})[-_][0-9]+`;
  const out = await mirrorGit(dir, ['log', '--all', '--no-merges', '--source', '-i', '-E', `--grep=${grep}`, '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%S%x1f%B%x1e']);
  for (const rec of out.split('\x1e')) {
    const [sha, an, ae, at, src, ...msg] = rec.replace(/^\n+/, '').split('\x1f');
    if (!sha) continue;
    const branch = src?.replace(/^refs\/heads\//, '') || null;
    linkCommit(repo, { id: sha.trim(), message: msg.join('\x1f').trim(), timestamp: at, author: { name: an, email: ae } }, branch);
  }
}

/** Backfill every repository the bot can see. Safe to run repeatedly; one run at a time. */
export async function syncForgejo(): Promise<void> {
  if (status.running) return;
  if (!forgejoConfigured()) throw new HttpError(400, 'Forgejo is not configured');
  Object.assign(status, { running: true, started_at: now(), finished_at: null, repos_done: 0, repos_total: 0, current: null, error: null, errors: [] });
  try {
    const repos = (await refreshRepos()).filter((r) => !r.mirror);
    status.repos_total = repos.length;
    for (const r of repos) {
      status.current = r.full_name;
      try {
        await syncRepo(r);
      } catch (e) {
        status.errors.push(`${r.full_name}: ${redact((e as Error).message).slice(0, 400)}`);
      }
      status.repos_done++;
    }
    setSetting('forgejo_last_sync', now());
  } catch (e) {
    status.error = redact((e as Error).message);
  } finally {
    Object.assign(status, { running: false, finished_at: now(), current: null });
  }
}

/** Periodic safety-net sync (webhooks can be missed while Tasklane restarts). */
export function startForgejoSync() {
  const hours = Number(process.env.TASKLANE_FORGEJO_SYNC_HOURS ?? 6);
  if (!(hours > 0)) return;
  const tick = () => {
    if (!forgejoConfigured()) return;
    const last = getSetting('forgejo_last_sync');
    if (last && Date.now() - Date.parse(last) < hours * 3600_000 - 60_000) return;
    syncForgejo().catch((e) => console.error('[forgejo] sync failed:', redact(e.message)));
  };
  setTimeout(tick, 30_000).unref();
  setInterval(tick, 15 * 60_000).unref();
}

/** Constant-time check of the X-Forgejo-Signature header (hex HMAC-SHA256 of the raw body). */
export function verifySignature(raw: string, signature: string | undefined): boolean {
  const secret = forgejoWebhookSecret();
  if (!secret || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.trim().toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
