import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getSetting } from '../db.ts';

const exec = promisify(execFile);

export async function git(cwd: string, args: string[], opts: { timeoutMs?: number; env?: Record<string, string> } = {}) {
  const { stdout } = await exec('git', args, {
    cwd,
    timeout: opts.timeoutMs ?? 5 * 60_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...opts.env },
  });
  return stdout.trim();
}

export const githubToken = () => process.env.GITHUB_TOKEN || getSetting('github_token');
/** Bitbucket Cloud API token auth: Atlassian account email + API token (app passwords are retired). */
export const bitbucketAuth = () => {
  const email = process.env.BITBUCKET_EMAIL || getSetting('bitbucket_email');
  const token = process.env.BITBUCKET_API_TOKEN || getSetting('bitbucket_api_token');
  return email && token ? { email, token } : null;
};

export interface RemoteInfo {
  host: 'github' | 'bitbucket' | 'other';
  owner: string;
  repo: string;
}

export function parseRemote(url: string): RemoteInfo | null {
  const m = /(?:git@|https?:\/\/(?:[^@/]+@)?)([^:/]+)[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return null;
  const host = m[1].includes('github') ? 'github' : m[1].includes('bitbucket') ? 'bitbucket' : 'other';
  return { host, owner: m[2], repo: m[3] };
}

/** For https remotes, embed the configured credentials so clone/push work non-interactively. */
export function authedUrl(url: string): string {
  if (!url.startsWith('https://')) return url;
  const info = parseRemote(url);
  const u = new URL(url);
  if (info?.host === 'github' && githubToken()) {
    u.username = 'x-access-token';
    u.password = githubToken()!;
  } else if (info?.host === 'bitbucket' && bitbucketAuth()) {
    u.username = 'x-bitbucket-api-token-auth';
    u.password = bitbucketAuth()!.token;
  }
  return u.toString();
}

/** Strip credentials from anything we log or store. */
export const redact = (s: string) => s.replace(/(https?:\/\/)[^@\s/]+@/g, '$1***@');

export async function openPullRequest(remoteUrl: string, p: { title: string; body: string; head: string; base: string }): Promise<string | null> {
  const info = parseRemote(remoteUrl);
  if (!info) return null;
  if (info.host === 'github' && githubToken()) {
    const res = await fetch(`https://api.github.com/repos/${info.owner}/${info.repo}/pulls`, {
      method: 'POST',
      headers: { authorization: `Bearer ${githubToken()}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
      body: JSON.stringify({ title: p.title, body: p.body, head: p.head, base: p.base, draft: false }),
    });
    const json = (await res.json()) as any;
    if (!res.ok) throw new Error(`GitHub PR: ${json.message ?? res.status} ${JSON.stringify(json.errors ?? '')}`);
    return json.html_url;
  }
  if (info.host === 'bitbucket' && bitbucketAuth()) {
    const { email, token } = bitbucketAuth()!;
    const res = await fetch(`https://api.bitbucket.org/2.0/repositories/${info.owner}/${info.repo}/pullrequests`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64'), 'content-type': 'application/json' },
      body: JSON.stringify({ title: p.title, description: p.body, source: { branch: { name: p.head } }, destination: { branch: { name: p.base } }, close_source_branch: true }),
    });
    const json = (await res.json()) as any;
    if (!res.ok) throw new Error(`Bitbucket PR: ${json.error?.message ?? res.status}`);
    return json.links?.html?.href ?? null;
  }
  return null;
}
