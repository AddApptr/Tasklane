// Claude seats: each person links their own Claude subscription (a 1-year token from `claude setup-token`)
// so automatic work done on their behalf, like reviewing the pull requests they open, runs on their own seat.
//
// Linking happens in the browser: Tasklane runs the real `claude setup-token` in a pseudo-terminal, shows the
// sign-in link it prints, and feeds back the code the person pastes. People can also paste a token they made
// themselves. Tokens are encrypted at rest with TASKLANE_SECRET_KEY and only ever handed to Claude Code as
// CLAUDE_CODE_OAUTH_TOKEN for that person's own runs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { all, get, now, run } from '../db.ts';
import { HttpError } from '../auth.ts';
import { claudeModel } from './ai.ts';

const TOKEN_RE = /sk-ant-oat\d\d-[A-Za-z0-9_-]{20,}/;
const SETUP_TTL_MS = 10 * 60_000;

// ---------- encryption ----------

function key(): Buffer {
  const raw = process.env.TASKLANE_SECRET_KEY;
  if (!raw) throw new HttpError(503, 'Claude seats are not enabled: TASKLANE_SECRET_KEY is not set on the server');
  return crypto.createHash('sha256').update(raw).digest();
}
export const seatsEnabled = () => !!process.env.TASKLANE_SECRET_KEY;

function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}
function decrypt(blob: string): string {
  const [v, iv, tag, enc] = blob.split(':');
  if (v !== 'v1') throw new Error('Unknown seat token format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}

// ---------- storage ----------

export interface SeatInfo {
  linked: boolean;
  hint: string | null;
  created_at: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  last_error: string | null;
}

export function seatInfo(userId: string): SeatInfo {
  const r = get<any>('SELECT hint, created_at, expires_at, last_used_at, last_error FROM claude_seats WHERE user_id = ?', [userId]);
  return r ? { linked: true, ...r } : { linked: false, hint: null, created_at: null, expires_at: null, last_used_at: null, last_error: null };
}

export function saveSeatToken(userId: string, token: string) {
  const t = token.trim();
  if (!TOKEN_RE.test(t) || t.match(TOKEN_RE)![0] !== t) throw new HttpError(400, 'That is not a Claude Code token (it starts with sk-ant-oat…). Run `claude setup-token` to make one.');
  const created = now();
  const expires = new Date(Date.now() + 365 * 86400_000).toISOString();
  run(
    `INSERT INTO claude_seats (user_id, token_enc, hint, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET token_enc = excluded.token_enc, hint = excluded.hint, created_at = excluded.created_at,
       expires_at = excluded.expires_at, last_used_at = NULL, last_error = NULL`,
    [userId, encrypt(t), `…${t.slice(-4)}`, created, expires],
  );
}

export function removeSeat(userId: string) {
  run('DELETE FROM claude_seats WHERE user_id = ?', [userId]);
}

/** The person's token for a run on their behalf, or null when they have not linked a seat. */
export function seatToken(userId: string): string | null {
  const r = get<{ token_enc: string }>('SELECT token_enc FROM claude_seats WHERE user_id = ?', [userId]);
  if (!r || !seatsEnabled()) return null;
  return decrypt(r.token_enc);
}

export function markSeat(userId: string, error: string | null) {
  run('UPDATE claude_seats SET last_used_at = ?, last_error = ? WHERE user_id = ?', [now(), error, userId]);
}

/** Every stored token, for scrubbing anything a run is about to publish. */
export function allSeatTokens(): string[] {
  if (!seatsEnabled()) return [];
  const out: string[] = [];
  for (const r of all<{ token_enc: string }>('SELECT token_enc FROM claude_seats')) {
    try {
      out.push(decrypt(r.token_enc));
    } catch {}
  }
  return out;
}

// ---------- browser linking: `claude setup-token` in a pseudo-terminal ----------

/** Path of the Claude Code binary shipped with the Agent SDK (TASKLANE_CLAUDE_BIN overrides, for tests). */
export function claudeBinary(): string {
  if (process.env.TASKLANE_CLAUDE_BIN) return process.env.TASKLANE_CLAUDE_BIN;
  const require = createRequire(import.meta.url);
  const libc = fs.existsSync('/etc/alpine-release') ? '-musl' : '';
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${libc}`;
  return path.join(path.dirname(require.resolve(`${pkg}/package.json`)), 'claude');
}

interface SetupSession {
  id: string;
  userId: string;
  proc: ChildProcess;
  home: string;
  out: string;
  timer: NodeJS.Timeout;
}
const sessions = new Map<string, SetupSession>();

const clean = (s: string) =>
  s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '') // OSC (hyperlinks, titles)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '') // CSI
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\r/g, '');

function endSession(s: SetupSession) {
  clearTimeout(s.timer);
  sessions.delete(s.id);
  try {
    s.proc.kill('SIGKILL');
  } catch {}
  fs.rmSync(s.home, { recursive: true, force: true });
}

/** The last lines `claude setup-token` printed, without tokens, for error messages and the server log. */
const tail = (text: string, n = 4) =>
  text
    .replace(new RegExp(TOKEN_RE.source, 'g'), '[token]')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-n)
    .join(' · ')
    .slice(0, 500);

/**
 * Wait until `pick` finds what we want in the output, `fail` recognises an error the CLI printed (it then waits for
 * Enter, so we would otherwise sit out the whole timeout), the process exits, or time runs out.
 */
function waitFor<T>(s: SetupSession, pick: (text: string) => T | null, ms: number, what: string, fail: (text: string) => string | null = () => null): Promise<T> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const text = clean(s.out);
      const v = pick(text);
      if (v) {
        done();
        return resolve(v);
      }
      const err = fail(text);
      if (err) {
        done();
        console.error(`[claude-seat] setup-token refused: ${tail(text)}`);
        reject(new HttpError(400, err));
      }
    };
    const onExit = () => {
      done();
      const text = clean(s.out);
      const v = pick(text);
      if (v) return resolve(v);
      console.error(`[claude-seat] setup-token exited before ${what}: ${tail(text, 12)}`);
      reject(new HttpError(502, `claude setup-token ended before ${what}: ${tail(text)}`));
    };
    const t = setTimeout(() => {
      done();
      const text = clean(s.out);
      console.error(`[claude-seat] timed out waiting for ${what}: ${tail(text, 12)}`);
      reject(new HttpError(504, `No ${what} from claude setup-token. It last said: ${tail(text) || '(nothing)'}`));
    }, ms);
    const done = () => {
      clearTimeout(t);
      s.proc.stdout?.off('data', check);
      s.proc.off('exit', onExit);
    };
    s.proc.stdout?.on('data', check);
    s.proc.once('exit', onExit);
    check();
  });
}

/** Stop every pending sign-in (server shutdown, tests). */
export function endAllSeatSetups() {
  for (const s of [...sessions.values()]) endSession(s);
}

/** Start `claude setup-token` and return the sign-in link it prints. */
export async function startSeatSetup(userId: string): Promise<{ session: string; url: string }> {
  key(); // fail early when seats are disabled
  for (const s of sessions.values()) if (s.userId === userId) endSession(s);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-seat-'));
  const bin = claudeBinary();
  // `script` gives it a terminal; a wide one keeps the link on one line.
  const proc = spawn('script', ['-qfec', `stty cols 2000 rows 50 2>/dev/null; exec '${bin.replace(/'/g, "'\\''")}' setup-token`, '/dev/null'], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TERM: 'xterm-256color', LANG: 'C.UTF-8' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const s: SetupSession = { id: crypto.randomUUID(), userId, proc, home, out: '', timer: setTimeout(() => endSession(s), SETUP_TTL_MS) };
  s.timer.unref?.();
  proc.stdout!.on('data', (d) => (s.out += d.toString('utf8')));
  proc.stderr!.on('data', (d) => (s.out += d.toString('utf8')));
  sessions.set(s.id, s);
  try {
    const url = await waitFor(
      s,
      (text) => {
        const i = text.indexOf('https://');
        if (i < 0) return null;
        const end = text.indexOf('Paste', i);
        if (end < 0) return null;
        const u = text.slice(i, end).replace(/\s+/g, '');
        return /^https:\/\/[^\s]+\/oauth\/authorize\?/.test(u) ? u : null;
      },
      45_000,
      'sign-in link',
    );
    return { session: s.id, url };
  } catch (e) {
    endSession(s);
    throw e;
  }
}

/** Hand the pasted code to the waiting `claude setup-token`, store the token it prints. */
export async function finishSeatSetup(userId: string, sessionId: string, code: string): Promise<SeatInfo> {
  const s = sessions.get(sessionId);
  if (!s || s.userId !== userId) throw new HttpError(410, 'This sign-in expired. Start again.');
  const before = s.out.length;
  // Copying from the browser can bring line breaks or spaces into the middle of the code.
  // The code and Enter go separately: Claude Code takes a long chunk as a paste and keeps an Enter inside it as a
  // line break in the field instead of submitting (real codes are ~90 characters).
  s.proc.stdin!.write(code.replace(/\s+/g, ''));
  await new Promise((r) => setTimeout(r, 400));
  s.proc.stdin!.write('\r');
  try {
    const token = await waitFor(
      s,
      () => clean(s.out.slice(before)).match(TOKEN_RE)?.[0] ?? null,
      90_000,
      'token',
      () => {
        const m = /OAuth error:\s*([^\n]*?)(?:Press\s+Enter|\n|$)/i.exec(clean(s.out.slice(before)));
        return m ? `Claude didn't accept that code: ${m[1].trim()} Start again and use the code from the new sign-in.` : null;
      },
    );
    saveSeatToken(userId, token);
    return seatInfo(userId);
  } finally {
    endSession(s);
  }
}

// ---------- review preferences (model, thinking, effort) ----------

/** Models offered in the picker. Others matching claude-… are accepted too, for new releases. */
export const REVIEW_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', hint: 'most thorough' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', hint: 'balanced' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', hint: 'fastest, lightest on your quota' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', hint: '' },
];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface ReviewPrefs {
  model: string | null;
  thinking: 'adaptive' | 'off' | null;
  effort: Effort | null;
}

export function reviewPrefs(userId: string): ReviewPrefs {
  return get<ReviewPrefs>('SELECT model, thinking, effort FROM claude_review_prefs WHERE user_id = ?', [userId]) ?? { model: null, thinking: null, effort: null };
}

export function saveReviewPrefs(userId: string, p: ReviewPrefs) {
  if (p.model && !/^claude-[a-z0-9.-]{2,60}$/.test(p.model)) throw new HttpError(400, `Unknown model ${p.model}`);
  run(
    `INSERT INTO claude_review_prefs (user_id, model, thinking, effort, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET model = excluded.model, thinking = excluded.thinking, effort = excluded.effort, updated_at = excluded.updated_at`,
    [userId, p.model, p.thinking, p.effort, now()],
  );
  return reviewPrefs(userId);
}

/** What a review on this person's seat actually runs with. */
export function effectiveReviewSettings(userId: string | null) {
  const p = userId ? reviewPrefs(userId) : { model: null, thinking: null, effort: null };
  return {
    model: p.model || claudeModel(),
    thinking: (p.thinking ?? 'adaptive') as 'adaptive' | 'off',
    effort: p.effort ?? null,
  };
}
