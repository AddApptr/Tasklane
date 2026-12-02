import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, id, insert, now, run, update } from '../db.ts';
import {
  HttpError,
  createApiToken,
  createSession,
  destroySession,
  hashPassword,
  isOrgAdmin,
  randomToken,
  requireOrgAdmin,
  requireUser,
  sha256,
  verifyPassword,
} from '../auth.ts';
import { config } from '../config.ts';
import { google, passwordLoginEnabled } from './google.ts';
import { sendWeeklySummary } from '../services/weeklySummary.ts';
import { EMAIL_KINDS, emailAllowed, mailer, parsePrefs, savePrefs, sendTestEmail } from '../services/email.ts';

const COLORS = ['#6366f1', '#ec4899', '#14b8a6', '#f59e0b', '#8b5cf6', '#ef4444', '#0ea5e9', '#22c55e', '#f97316'];
const pickColor = () => COLORS[Math.floor(Math.random() * COLORS.length)];

export const PUBLIC_USER_COLS = 'id, email, name, role, color, avatar_url, slack_user_id, active, is_bot, created_at';

export default async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/status', async (req) => {
    const hasUsers = !!get('SELECT 1 FROM users WHERE is_bot = 0 AND (password_hash IS NOT NULL OR google_sub IS NOT NULL) LIMIT 1');
    return {
      needsSetup: !hasUsers,
      user: req.user,
      auth: { google: google.enabled(), password: passwordLoginEnabled(), domains: google.allowedDomains() },
    };
  });

  // First-run: create the workspace owner.
  app.post('/api/auth/setup', async (req, reply) => {
    if (!passwordLoginEnabled()) throw new HttpError(403, 'Password sign-in is disabled; use Google sign-in');
    if (get('SELECT 1 FROM users WHERE is_bot = 0 AND (password_hash IS NOT NULL OR google_sub IS NOT NULL) LIMIT 1')) throw new HttpError(409, 'Already set up');
    const body = z.object({ name: z.string().min(1), email: z.email(), password: z.string().min(8), workspaceName: z.string().optional() }).parse(req.body);
    const existing = get<{ id: string }>('SELECT id FROM users WHERE email = ?', [body.email]);
    const userId = existing?.id ?? id();
    if (existing) update('users', userId, { name: body.name, password_hash: hashPassword(body.password), role: 'owner', active: 1 });
    else insert('users', { id: userId, email: body.email, name: body.name, password_hash: hashPassword(body.password), role: 'owner', color: pickColor(), created_at: now() });
    if (body.workspaceName) run(`INSERT OR REPLACE INTO settings (key, value) VALUES ('workspace_name', ?)`, [body.workspaceName]);
    createSession(reply, userId);
    return { ok: true };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!passwordLoginEnabled()) throw new HttpError(403, 'Password sign-in is disabled; use Google sign-in');
    const body = z.object({ email: z.string(), password: z.string() }).parse(req.body);
    const u = get<{ id: string; password_hash: string | null; active: number }>('SELECT id, password_hash, active FROM users WHERE email = ? AND is_bot = 0', [body.email.trim()]);
    if (!u || !u.active || !verifyPassword(body.password, u.password_hash)) throw new HttpError(401, 'Invalid email or password');
    createSession(reply, u.id);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    destroySession(req, reply);
    return { ok: true };
  });

  app.get('/api/me', async (req) => requireUser(req));

  app.patch('/api/me', async (req) => {
    const me = requireUser(req);
    const body = z
      .object({ name: z.string().min(1).optional(), color: z.string().optional(), slack_user_id: z.string().nullable().optional(), currentPassword: z.string().optional(), newPassword: z.string().min(8).optional() })
      .parse(req.body);
    if (body.newPassword) {
      const row = get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', [me.id])!;
      if (!verifyPassword(body.currentPassword ?? '', row.password_hash)) throw new HttpError(400, 'Current password is wrong');
      update('users', me.id, { password_hash: hashPassword(body.newPassword) });
    }
    update('users', me.id, { name: body.name, color: body.color, slack_user_id: body.slack_user_id });
    return get(`SELECT ${PUBLIC_USER_COLS} FROM users WHERE id = ?`, [me.id]);
  });

  // Email notification preferences (rollout-gated by TASKLANE_EMAIL_USERS).
  app.get('/api/me/email-prefs', async (req) => {
    const me = requireUser(req);
    const row = get<{ email_prefs: string | null }>('SELECT email_prefs FROM users WHERE id = ?', [me.id]);
    return { available: emailAllowed(me.email), configured: mailer.configured(), email: me.email, kinds: EMAIL_KINDS, prefs: parsePrefs(row?.email_prefs) };
  });
  app.put('/api/me/email-prefs', async (req) => {
    const me = requireUser(req);
    if (!emailAllowed(me.email)) throw new HttpError(403, 'Email notifications are not enabled for your account yet');
    const body = z
      .object({ enabled: z.boolean(), kinds: z.record(z.string(), z.boolean()) })
      .parse(req.body);
    const prefs = parsePrefs(JSON.stringify(body));
    savePrefs(me.id, prefs);
    return { prefs };
  });
  app.post('/api/me/email-prefs/test', async (req) => {
    const me = requireUser(req);
    if (!emailAllowed(me.email)) throw new HttpError(403, 'Email notifications are not enabled for your account yet');
    try {
      await sendTestEmail(me.email);
    } catch (e: any) {
      throw new HttpError(502, e.message);
    }
    return { ok: true, to: me.email };
  });
  // Last week's summary for the caller, right now: to see what the Monday email looks like.
  app.post('/api/me/weekly-summary/send', async (req) => {
    const me = requireUser(req);
    if (!emailAllowed(me.email)) throw new HttpError(403, 'Email notifications are not enabled for your account yet');
    try {
      return { result: await sendWeeklySummary(me.id), to: me.email };
    } catch (e: any) {
      throw new HttpError(502, e.message);
    }
  });

  // Personal API tokens (used by the MCP server, scripts and CI).
  app.get('/api/me/tokens', async (req) => {
    const me = requireUser(req);
    return all('SELECT id, name, prefix, kind, expires_at, last_used_at, created_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC', [me.id]);
  });
  app.post('/api/me/tokens', async (req) => {
    const me = requireUser(req);
    const { name } = z.object({ name: z.string().min(1) }).parse(req.body);
    const t = createApiToken(me.id, name);
    return { id: t.id, name: t.name, token: t.token };
  });
  app.delete<{ Params: { id: string } }>('/api/me/tokens/:id', async (req) => {
    const me = requireUser(req);
    run('DELETE FROM api_tokens WHERE id = ? AND user_id = ?', [req.params.id, me.id]);
    return { ok: true };
  });

  // ---- Members ----
  app.get('/api/users', async (req) => {
    requireUser(req);
    return all(`SELECT ${PUBLIC_USER_COLS} FROM users ORDER BY is_bot, active DESC, name`);
  });

  app.patch<{ Params: { id: string } }>('/api/users/:id', async (req) => {
    const me = requireOrgAdmin(req);
    const body = z.object({ role: z.enum(['owner', 'admin', 'member', 'guest']).optional(), active: z.boolean().optional(), name: z.string().optional(), slack_user_id: z.string().nullable().optional() }).parse(req.body);
    const target = get<{ id: string; role: string }>('SELECT id, role FROM users WHERE id = ?', [req.params.id]);
    if (!target) throw new HttpError(404, 'User not found');
    if ((body.role === 'owner' || target.role === 'owner') && me.role !== 'owner') throw new HttpError(403, 'Only the owner can change owners');
    if (target.role === 'owner' && (body.role && body.role !== 'owner' || body.active === false)) {
      const owners = get<{ n: number }>(`SELECT COUNT(*) n FROM users WHERE role = 'owner' AND active = 1`)!.n;
      if (owners <= 1) throw new HttpError(400, 'The workspace needs at least one owner');
    }
    update('users', target.id, { role: body.role, active: body.active, name: body.name, slack_user_id: body.slack_user_id });
    if (body.active === false) run('DELETE FROM sessions WHERE user_id = ?', [target.id]);
    return get(`SELECT ${PUBLIC_USER_COLS} FROM users WHERE id = ?`, [target.id]);
  });

  // Admin-initiated password reset: returns a one-time link the admin shares.
  app.post<{ Params: { id: string } }>('/api/users/:id/reset-link', async (req) => {
    const me = requireOrgAdmin(req);
    const target = get<{ email: string; role: string }>('SELECT email, role FROM users WHERE id = ? AND is_bot = 0', [req.params.id]);
    if (!target) throw new HttpError(404, 'User not found');
    if (target.role === 'owner' && me.role !== 'owner') throw new HttpError(403, 'Only the owner can reset an owner');
    const token = randomToken();
    insert('invites', { id: id(), email: target.email, role: target.role, token_hash: sha256(token), invited_by: me.id, expires_at: new Date(Date.now() + 3 * 86400_000).toISOString(), created_at: now() });
    return { url: `${config.baseUrl}/invite/${token}` };
  });

  // ---- Invites ----
  app.get('/api/invites', async (req) => {
    requireOrgAdmin(req);
    return all('SELECT id, email, role, expires_at, created_at FROM invites WHERE accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC', [now()]);
  });

  app.post('/api/invites', async (req) => {
    const me = requireOrgAdmin(req);
    const body = z.object({ email: z.email(), role: z.enum(['admin', 'member', 'guest']).default('member'), project_ids: z.array(z.string()).default([]) }).parse(req.body);
    if (body.role === 'admin' && !isOrgAdmin(me)) throw new HttpError(403, 'Forbidden');
    const active = get<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE email = ? AND active = 1', [body.email]);
    if (active?.password_hash) throw new HttpError(409, 'That person is already a member');
    const token = randomToken();
    insert('invites', { id: id(), email: body.email, role: body.role, project_ids: body.project_ids, token_hash: sha256(token), invited_by: me.id, expires_at: new Date(Date.now() + 14 * 86400_000).toISOString(), created_at: now() });
    return { url: `${config.baseUrl}/invite/${token}` };
  });

  app.delete<{ Params: { id: string } }>('/api/invites/:id', async (req) => {
    requireOrgAdmin(req);
    run('DELETE FROM invites WHERE id = ?', [req.params.id]);
    return { ok: true };
  });

  app.get<{ Params: { token: string } }>('/api/invites/accept/:token', async (req) => {
    const inv = get<{ email: string; role: string }>('SELECT email, role FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?', [sha256(req.params.token), now()]);
    if (!inv) throw new HttpError(404, 'This invite link is invalid or has expired');
    const existing = get<{ name: string }>('SELECT name FROM users WHERE email = ?', [inv.email]);
    return { email: inv.email, role: inv.role, name: existing?.name ?? '', google: google.enabled(), password: passwordLoginEnabled() };
  });

  app.post<{ Params: { token: string } }>('/api/invites/accept/:token', async (req, reply) => {
    if (!passwordLoginEnabled()) throw new HttpError(403, 'Password sign-in is disabled; use Google sign-in');
    const inv = get<{ id: string; email: string; role: string; project_ids: string }>('SELECT * FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?', [sha256(req.params.token), now()]);
    if (!inv) throw new HttpError(404, 'This invite link is invalid or has expired');
    const body = z.object({ name: z.string().min(1), password: z.string().min(8) }).parse(req.body);
    // Users created by the Jira importer already exist without a password: claim them so history is kept.
    const existing = get<{ id: string; role: string }>('SELECT id, role FROM users WHERE email = ?', [inv.email]);
    const userId = existing?.id ?? id();
    if (existing) update('users', userId, { name: body.name, password_hash: hashPassword(body.password), active: 1, role: existing.role === 'owner' ? 'owner' : inv.role });
    else insert('users', { id: userId, email: inv.email, name: body.name, password_hash: hashPassword(body.password), role: inv.role, color: pickColor(), created_at: now() });
    for (const pid of JSON.parse(inv.project_ids) as string[]) {
      run(`INSERT OR IGNORE INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)`, [pid, userId, now()]);
    }
    run('UPDATE invites SET accepted_at = ? WHERE id = ?', [now(), inv.id]);
    createSession(reply, userId);
    return { ok: true };
  });
}
