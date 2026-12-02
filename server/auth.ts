import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { all, get, id, insert, now, run } from './db.ts';
import { config } from './config.ts';

export type OrgRole = 'owner' | 'admin' | 'member' | 'guest';
export type ProjectRole = 'admin' | 'member' | 'viewer';

export interface User {
  id: string;
  email: string;
  name: string;
  role: OrgRole;
  color: string;
  avatar_url: string | null;
  slack_user_id: string | null;
  active: number;
  is_bot: number;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

export const SESSION_COOKIE = 'tl_session';
const SESSION_DAYS = 30;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [scheme, saltB64, keyB64] = stored.split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function createSession(reply: FastifyReply, userId: string) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000);
  insert('sessions', { token_hash: sha256(token), user_id: userId, expires_at: expires.toISOString(), created_at: now() });
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    expires,
  });
}

export function destroySession(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function createApiToken(userId: string, name: string) {
  const token = `tl_${randomToken(24)}`;
  const row = insert('api_tokens', {
    id: id(),
    user_id: userId,
    name,
    token_hash: sha256(token),
    prefix: token.slice(0, 7),
    created_at: now(),
  });
  return { ...row, token };
}

const USER_COLS = 'id, email, name, role, color, avatar_url, slack_user_id, active, is_bot';

/** Resolve the current user from a session cookie or a `Bearer tl_...` API token. */
export function resolveUser(req: FastifyRequest): User | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) {
    const hash = sha256(auth.slice(7).trim());
    const tok = get<{ id: string; user_id: string; expires_at: string | null }>('SELECT id, user_id, expires_at FROM api_tokens WHERE token_hash = ?', [hash]);
    if (!tok || (tok.expires_at && tok.expires_at < now())) return null;
    run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', [now(), tok.id]);
    return get<User>(`SELECT ${USER_COLS} FROM users WHERE id = ? AND active = 1`, [tok.user_id]) ?? null;
  }
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const sess = get<{ user_id: string; expires_at: string }>(
    'SELECT user_id, expires_at FROM sessions WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!sess || sess.expires_at < now()) return null;
  return get<User>(`SELECT ${USER_COLS} FROM users WHERE id = ? AND active = 1`, [sess.user_id]) ?? null;
}

export function requireUser(req: FastifyRequest): User {
  if (!req.user) throw new HttpError(401, 'Not signed in');
  return req.user;
}

export const isOrgAdmin = (u: User) => u.role === 'owner' || u.role === 'admin';

export function requireOrgAdmin(req: FastifyRequest): User {
  const u = requireUser(req);
  if (!isOrgAdmin(u)) throw new HttpError(403, 'Workspace admin permission required');
  return u;
}

const PROJECT_RANK: Record<ProjectRole, number> = { viewer: 1, member: 2, admin: 3 };

/**
 * Effective project role:
 *  - workspace owners/admins are admins of every project
 *  - explicit project membership wins otherwise
 *  - public projects grant `member` to every non-guest workspace member
 *  - private projects (and guests) require explicit membership
 */
export function projectRole(user: User, project: { id: string; is_private: number }): ProjectRole | null {
  if (isOrgAdmin(user)) return 'admin';
  const m = get<{ role: ProjectRole }>('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?', [
    project.id,
    user.id,
  ]);
  if (m) return m.role;
  if (!project.is_private && user.role !== 'guest') return 'member';
  return null;
}

export function hasProjectRole(user: User, project: { id: string; is_private: number }, min: ProjectRole) {
  const role = projectRole(user, project);
  return !!role && PROJECT_RANK[role] >= PROJECT_RANK[min];
}

export function requireProjectRole(user: User, project: { id: string; is_private: number }, min: ProjectRole) {
  const role = projectRole(user, project);
  if (!role) throw new HttpError(404, 'Project not found');
  if (PROJECT_RANK[role] < PROJECT_RANK[min]) throw new HttpError(403, `Project ${min} permission required`);
  return role;
}

/** Ids of projects the user can see. */
export function visibleProjectIds(user: User): string[] {
  if (isOrgAdmin(user)) return all<{ id: string }>('SELECT id FROM projects').map((r) => r.id);
  return all<{ id: string }>(
    `SELECT id FROM projects WHERE (is_private = 0 AND $role != 'guest')
       OR id IN (SELECT project_id FROM project_members WHERE user_id = $uid)`,
    { role: user.role, uid: user.id },
  ).map((r) => r.id);
}

/** System user used as the author of Claude / Slack-bot comments. */
export function claudeBotUser(): User {
  let bot = get<User>(`SELECT ${USER_COLS} FROM users WHERE is_bot = 1 AND email = 'claude@tasklane.local'`);
  if (!bot) {
    insert('users', {
      id: id(),
      email: 'claude@tasklane.local',
      name: 'Claude',
      role: 'member',
      color: '#d97757',
      is_bot: 1,
      active: 1,
      created_at: now(),
    });
    bot = get<User>(`SELECT ${USER_COLS} FROM users WHERE is_bot = 1 AND email = 'claude@tasklane.local'`)!;
  }
  return bot;
}
