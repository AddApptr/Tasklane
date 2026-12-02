import type { FastifyInstance, FastifyReply } from 'fastify';
import { get, id, insert, now, run, update } from '../db.ts';
import { createSession, randomToken, sha256 } from '../auth.ts';
import { config } from '../config.ts';

/**
 * The picture to store for a Google account, or null to fall back to our own initials avatar.
 * An account without a photo still gets a `picture` claim: a generated tile with only the first letter of the
 * name. Nothing in the claim or the URL tells the two apart, but Google serves that tile as PNG and every
 * uploaded photo re-encoded as JPEG. If the check itself fails, keep the URL (the client falls back on its own).
 */
export async function googlePicture(url: string | undefined): Promise<string | null | undefined> {
  if (!url) return url;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    const type = res.headers.get('content-type') ?? '';
    await res.body?.cancel();
    if (res.ok && type.startsWith('image/png')) return null;
  } catch {}
  return url;
}

/**
 * "Sign in with Google" (OpenID Connect authorization-code flow), restricted to the company's
 * Google Workspace domains. New users from an allowed domain are provisioned on first sign-in.
 */
export const google = {
  clientId: () => process.env.GOOGLE_CLIENT_ID ?? '',
  clientSecret: () => process.env.GOOGLE_CLIENT_SECRET ?? '',
  enabled: () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  /** e.g. "example.com" or "example.com,example.org" */
  allowedDomains: () =>
    (process.env.TASKLANE_GOOGLE_DOMAINS ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
  /** Emails that become workspace owners when they sign in (bootstrap admins). */
  ownerEmails: () =>
    (process.env.TASKLANE_OWNER_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  defaultRole: () => (['admin', 'member', 'guest'].includes(process.env.TASKLANE_GOOGLE_DEFAULT_ROLE ?? '') ? process.env.TASKLANE_GOOGLE_DEFAULT_ROLE! : 'member'),
  redirectUri: () => `${config.baseUrl}/api/auth/google/callback`,
};

/** Password login stays available unless Google sign-in is on; TASKLANE_PASSWORD_LOGIN overrides. */
export const passwordLoginEnabled = () => {
  const v = process.env.TASKLANE_PASSWORD_LOGIN;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return !google.enabled();
};

const STATE_COOKIE = 'tl_oauth';
const COLORS = ['#6366f1', '#ec4899', '#14b8a6', '#f59e0b', '#8b5cf6', '#ef4444', '#0ea5e9', '#22c55e', '#f97316'];

function fail(reply: FastifyReply, message: string) {
  reply.clearCookie(STATE_COOKIE, { path: '/api/auth/google' });
  return reply.redirect(`/login?error=${encodeURIComponent(message)}`);
}

export default async function googleRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { next?: string; invite?: string } }>('/api/auth/google/start', async (req, reply) => {
    if (!google.enabled()) return fail(reply, 'Google sign-in is not configured');
    const state = randomToken(24);
    const nonce = randomToken(16);
    const next = req.query.next?.startsWith('/') && !req.query.next.startsWith('//') ? req.query.next : '/';
    reply.setCookie(STATE_COOKIE, JSON.stringify({ state, nonce, next, invite: req.query.invite ?? null }), {
      path: '/api/auth/google',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.secureCookies,
      maxAge: 600,
    });
    const domains = google.allowedDomains();
    const params = new URLSearchParams({
      client_id: google.clientId(),
      redirect_uri: google.redirectUri(),
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      prompt: 'select_account',
      // `hd` only pre-selects the account chooser; the domain is enforced on the callback.
      ...(domains.length === 1 ? { hd: domains[0] } : {}),
    });
    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/api/auth/google/callback', async (req, reply) => {
    if (req.query.error) return fail(reply, req.query.error === 'access_denied' ? 'Sign-in was cancelled' : `Google error: ${req.query.error}`);
    let saved: { state: string; nonce: string; next: string; invite: string | null };
    try {
      saved = JSON.parse(req.cookies[STATE_COOKIE] ?? '');
    } catch {
      return fail(reply, 'Your sign-in session expired, please try again');
    }
    if (!req.query.code || !req.query.state || req.query.state !== saved.state) return fail(reply, 'Invalid sign-in state, please try again');

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: req.query.code, client_id: google.clientId(), client_secret: google.clientSecret(), redirect_uri: google.redirectUri(), grant_type: 'authorization_code' }),
    });
    const tokens = (await tokenRes.json()) as { id_token?: string; error_description?: string };
    if (!tokenRes.ok || !tokens.id_token) return fail(reply, `Google sign-in failed: ${tokens.error_description ?? tokenRes.status}`);

    // The ID token came straight from Google's token endpoint over TLS, so per OIDC Core §3.1.3.7
    // its signature need not be re-verified; we still validate the claims.
    const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString('utf8')) as {
      iss: string; aud: string; exp: number; nonce?: string; email?: string; email_verified?: boolean; hd?: string; name?: string; picture?: string;
    };
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) || claims.aud !== google.clientId() || claims.exp * 1000 < Date.now() || claims.nonce !== saved.nonce)
      return fail(reply, 'Invalid Google ID token');
    const email = claims.email?.toLowerCase();
    if (!email || !claims.email_verified) return fail(reply, 'Your Google account has no verified email');

    // Workspace accounts carry `hd`; require it to match so personal gmail accounts can't sign in.
    const domains = google.allowedDomains();
    const domainOk = !domains.length || (!!claims.hd && domains.includes(claims.hd.toLowerCase()) && domains.includes(email.split('@')[1]));

    const invite = saved.invite
      ? get<{ id: string; email: string; role: string; project_ids: string }>('SELECT * FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?', [sha256(saved.invite), now()])
      : undefined;
    if (invite && invite.email.toLowerCase() !== email) return fail(reply, `This invite is for ${invite.email}, but you signed in as ${email}`);

    let user = get<{ id: string; role: string; active: number; password_hash: string | null; google_sub: string | null; is_bot: number }>('SELECT * FROM users WHERE email = ?', [email]);
    const isFirstUser = !get('SELECT 1 FROM users WHERE is_bot = 0 AND (password_hash IS NOT NULL OR google_sub IS NOT NULL) LIMIT 1');
    const bootstrapOwner = google.ownerEmails().includes(email) || (isFirstUser && domainOk);

    if (!domainOk && !invite && !(user?.active && user.google_sub)) {
      return fail(reply, domains.length ? `Use your ${domains.join(' / ')} Google account` : 'Not allowed');
    }
    if (user?.is_bot) return fail(reply, 'Not allowed');
    // Placeholders (e.g. from the Jira import) are inactive and have never signed in; anyone else inactive was deactivated.
    if (user && !user.active && (user.password_hash || user.google_sub)) return fail(reply, 'Your account has been deactivated. Ask a workspace admin.');

    const role = bootstrapOwner ? 'owner' : (invite?.role ?? google.defaultRole());
    const picture = await googlePicture(claims.picture);
    if (!user) {
      const uid = id();
      insert('users', { id: uid, email, name: claims.name || email.split('@')[0], role, color: COLORS[Math.floor(Math.random() * COLORS.length)], google_sub: (claims as any).sub, avatar_url: picture ?? null, created_at: now() });
      user = get('SELECT * FROM users WHERE id = ?', [uid])!;
    } else {
      // Claim placeholder users created by the Jira importer (inactive, no password) on first sign-in.
      const claiming = !user.active && !user.password_hash && !user.google_sub;
      update('users', user.id, {
        google_sub: (claims as any).sub,
        avatar_url: picture,
        active: 1,
        name: claiming && claims.name ? claims.name : undefined,
        role: bootstrapOwner ? 'owner' : claiming ? role : invite ? invite.role : undefined,
      });
    }
    if (invite) {
      for (const pid of JSON.parse(invite.project_ids) as string[])
        run(`INSERT OR IGNORE INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)`, [pid, user!.id, now()]);
      run('UPDATE invites SET accepted_at = ? WHERE id = ?', [now(), invite.id]);
    }
    reply.clearCookie(STATE_COOKIE, { path: '/api/auth/google' });
    createSession(reply, user!.id);
    return reply.redirect(saved.next || '/');
  });
}
