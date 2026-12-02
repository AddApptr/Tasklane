// Remote MCP connector: the Tasklane tools over Streamable HTTP, protected by OAuth 2.1, for claude.ai,
// Claude in Slack and the Claude apps (which can't run the stdio server in mcp/server.ts).
//
// These routes are self-contained under one prefix so a deployment can keep Tasklane on a private
// network and publish only the connector through a reverse proxy. Such a proxy needs to forward ONLY:
//   /tasklane/mcp                                           MCP JSON-RPC (Bearer, oauth tokens only)
//   /tasklane/mcp/*                                         register, authorize, google/callback, authorize/approve, token
//   /.well-known/oauth-protected-resource/tasklane/mcp      RFC 9728 metadata
//   /.well-known/oauth-authorization-server/tasklane/mcp    RFC 8414 metadata
// Keep that list (also in docs/claude-code.md) in sync with the routes below.
//
// Flow: claude.ai registers itself (DCR) → /authorize → Google sign-in (company domain, existing active
// Tasklane user) → consent page → one-shot code → /token (PKCE S256) → 1h access token + 30d rotating
// refresh token, stored hashed in api_tokens (kind 'oauth'). Tools then call Tasklane's own REST API
// in-process with that token, so all the usual permission checks apply.
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { get, getSetting, id, insert, now, run, setSetting } from '../db.ts';
import { randomToken, sha256 } from '../auth.ts';
import { config } from '../config.ts';
import { google } from './google.ts';
import { parseApiResponse, registerTasklaneTools, type ApiFn } from '../../mcp/tools.ts';

export const MCP_PATH = '/tasklane/mcp';
/**
 * Tools not offered over the public connector. Connector clients (claude.ai, Claude in Slack) read
 * untrusted text, so a prompt injection must not be able to start a server-side Claude run, which
 * executes repo code with permission prompts off. Runs stay available from the issue page, the
 * trigger label, `/tasklane run` in Slack and the stdio MCP server.
 */
export const REMOTE_EXCLUDED_TOOLS = ['run_claude'];
/** Registered clients that never completed a sign-in are deleted after this long. */
const UNUSED_CLIENT_TTL_MS = 86400_000;
const BIND_COOKIE = 'tl_mcp_auth';
const REQUEST_TTL_S = 600;
const CODE_TTL_MS = 60_000;
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_TTL_MS = 30 * 86400_000;

/** Hosts claude.ai-style clients may redirect to after consent. Loopback is for Claude Code / local clients. */
const redirectHosts = () =>
  (process.env.TASKLANE_MCP_REDIRECT_HOSTS ?? 'claude.ai,claude.com,localhost,127.0.0.1')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

function redirectUriAllowed(uri: unknown): uri is string {
  if (typeof uri !== 'string') return false;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  if (!redirectHosts().includes(host)) return false;
  const loopback = host === 'localhost' || host === '127.0.0.1';
  return u.protocol === 'https:' || (loopback && u.protocol === 'http:');
}

// ---------- signed, expiring blobs (auth request + consent ticket travel through the browser) ----------

function secret(): Buffer {
  let s = getSetting('mcp_oauth_secret');
  if (!s) {
    s = crypto.randomBytes(32).toString('hex');
    setSetting('mcp_oauth_secret', s);
  }
  return Buffer.from(s, 'hex');
}

function sign(payload: Record<string, unknown>, ttlS: number): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlS * 1000 })).toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verify<T = any>(token: unknown): T | null {
  if (typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', secret()).update(body).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  return data.exp > Date.now() ? (data as T) : null;
}

// ---------- helpers ----------

const origin = (req: FastifyRequest) => `${req.protocol}://${req.host}`;
const resourceUrl = (req: FastifyRequest) => origin(req) + MCP_PATH;
const s256 = (v: string) => crypto.createHash('sha256').update(v).digest('base64url');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface AuthParams {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state: string | null;
  scope: string;
  resource: string;
}

interface Client {
  id: string;
  name: string;
  redirect_uris: string;
  auth_method: string;
  secret_hash: string | null;
}

const clientById = (cid: unknown) => (typeof cid === 'string' ? get<Client>('SELECT * FROM oauth_clients WHERE id = ?', [cid]) : undefined);

/** One-shot authorization codes; in memory is fine (single process, 60s lifetime). */
const codes = new Map<string, AuthParams & { user_id: string; expires: number }>();

function page(reply: FastifyReply, status: number, title: string, inner: string) {
  return reply
    .code(status)
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'")
    .header('cache-control', 'no-store')
    .type('text/html; charset=utf-8')
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{color-scheme:light dark;--bg:#f4f4f5;--card:#fff;--fg:#18181b;--muted:#71717a;--brand:#4f46e5;--line:#e4e4e7}
@media (prefers-color-scheme:dark){:root{--bg:#09090b;--card:#18181b;--fg:#fafafa;--muted:#a1a1aa;--line:#27272a}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;padding:16px;box-sizing:border-box}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px;max-width:420px;width:100%}
h1{font-size:18px;margin:0 0 12px}p{margin:0 0 12px;color:var(--muted)}b{color:var(--fg)}
.row{display:flex;gap:8px;margin-top:20px}button{flex:1;padding:10px;border-radius:8px;border:1px solid var(--line);font:inherit;cursor:pointer;background:transparent;color:var(--fg)}
button.primary{background:var(--brand);border-color:var(--brand);color:#fff}
</style></head><body><div class="card">${inner}</div></body></html>`);
}

function issueTokens(reply: FastifyReply, userId: string, client: Client, scope: string) {
  run('UPDATE oauth_clients SET used_at = ? WHERE id = ?', [now(), client.id]);
  run(`DELETE FROM api_tokens WHERE kind = 'oauth' AND refresh_expires_at < ?`, [now()]);
  const access = `tlo_${randomToken(32)}`;
  const refresh = `tlr_${randomToken(32)}`;
  insert('api_tokens', {
    id: id(),
    user_id: userId,
    name: client.name || 'Claude connector',
    token_hash: sha256(access),
    prefix: access.slice(0, 8),
    created_at: now(),
    kind: 'oauth',
    expires_at: new Date(Date.now() + ACCESS_TTL_MS).toISOString(),
    oauth_client_id: client.id,
    refresh_hash: sha256(refresh),
    refresh_expires_at: new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
  });
  return reply
    .header('cache-control', 'no-store')
    .send({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope });
}

const oauthError = (reply: FastifyReply, status: number, error: string, description?: string) =>
  reply.code(status).header('cache-control', 'no-store').send({ error, ...(description ? { error_description: description } : {}) });

/** Confidential clients authenticate with client_secret_post or client_secret_basic. */
function clientAuthenticated(req: FastifyRequest, client: Client, body: Record<string, string>): boolean {
  if (client.auth_method === 'none') return true;
  let given = body.client_secret;
  const basic = req.headers.authorization;
  if (!given && basic?.startsWith('Basic ')) given = decodeURIComponent(Buffer.from(basic.slice(6), 'base64').toString().split(':')[1] ?? '');
  return !!given && !!client.secret_hash && sha256(given) === client.secret_hash;
}

// ---------- routes ----------

export default async function mcpRoutes(app: FastifyInstance) {
  // OAuth token / approve requests are form-encoded. Scoped to this plugin.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  // --- discovery ---
  const protectedResource = async (req: FastifyRequest) => ({
    resource: resourceUrl(req),
    authorization_servers: [resourceUrl(req)],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp'],
    resource_name: 'Tasklane',
  });
  const authServer = async (req: FastifyRequest) => {
    const base = resourceUrl(req);
    return {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['mcp'],
    };
  };
  app.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, protectedResource);
  app.get(`/.well-known/oauth-authorization-server${MCP_PATH}`, authServer);
  app.get(`${MCP_PATH}/.well-known/oauth-authorization-server`, authServer);

  // --- dynamic client registration (RFC 7591) ---
  app.post(`${MCP_PATH}/register`, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, any>;
    const uris: unknown[] = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!uris.length || uris.length > 10 || !uris.every(redirectUriAllowed))
      return oauthError(reply, 400, 'invalid_redirect_uri', `redirect_uris must be https on one of: ${redirectHosts().join(', ')}`);
    const method = body.token_endpoint_auth_method ?? 'none';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) return oauthError(reply, 400, 'invalid_client_metadata', 'Unsupported token_endpoint_auth_method');
    const clientId = `tlc_${randomToken(16)}`;
    const clientSecret = method === 'none' ? null : `tls_${randomToken(32)}`;
    const name = String(body.client_name ?? 'MCP client').slice(0, 100);
    run('DELETE FROM oauth_clients WHERE used_at IS NULL AND created_at < ?', [new Date(Date.now() - UNUSED_CLIENT_TTL_MS).toISOString()]);
    insert('oauth_clients', { id: clientId, name, redirect_uris: JSON.stringify(uris), auth_method: method, secret_hash: clientSecret ? sha256(clientSecret) : null, created_at: now() });
    return reply.code(201).send({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: method,
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    });
  });

  // --- authorize: validate, then send the browser to Google ---
  app.get<{ Querystring: Record<string, string> }>(`${MCP_PATH}/authorize`, async (req, reply) => {
    const q = req.query;
    const client = clientById(q.client_id);
    if (!client) return page(reply, 400, 'Invalid request', '<h1>Unknown client</h1><p>Remove the connector and add it again.</p>');
    if (!JSON.parse(client.redirect_uris).includes(q.redirect_uri)) return page(reply, 400, 'Invalid request', '<h1>Invalid redirect URI</h1>');
    // From here on, errors go back to the client per RFC 6749 §4.1.2.1.
    const back = (error: string) => {
      const u = new URL(q.redirect_uri);
      u.searchParams.set('error', error);
      if (q.state) u.searchParams.set('state', q.state);
      return reply.redirect(u.toString());
    };
    if (q.response_type !== 'code') return back('unsupported_response_type');
    if (!q.code_challenge || (q.code_challenge_method ?? 'S256') !== 'S256') return back('invalid_request');
    if (!google.enabled()) return page(reply, 503, 'Unavailable', '<h1>Google sign-in is not configured</h1><p>Ask a Tasklane admin.</p>');

    const bind = randomToken(16);
    const nonce = randomToken(16);
    const params: AuthParams = {
      client_id: client.id,
      redirect_uri: q.redirect_uri,
      code_challenge: q.code_challenge,
      state: q.state ?? null,
      scope: q.scope || 'mcp',
      resource: q.resource || resourceUrl(req),
    };
    reply.setCookie(BIND_COOKIE, bind, { path: MCP_PATH, httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https', maxAge: REQUEST_TTL_S });
    const domains = google.allowedDomains();
    const g = new URLSearchParams({
      client_id: google.clientId(),
      redirect_uri: `${origin(req)}${MCP_PATH}/google/callback`,
      response_type: 'code',
      scope: 'openid email',
      state: sign({ params, bind, nonce }, REQUEST_TTL_S),
      nonce,
      prompt: 'select_account',
      ...(domains.length === 1 ? { hd: domains[0] } : {}),
    });
    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${g}`);
  });

  // --- Google callback: identify the user, show the consent page ---
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(`${MCP_PATH}/google/callback`, async (req, reply) => {
    const fail = (msg: string) => page(reply, 400, 'Sign-in failed', `<h1>Sign-in failed</h1><p>${esc(msg)}</p>`);
    const st = verify<{ params: AuthParams; bind: string; nonce: string }>(req.query.state);
    if (!st || st.bind !== req.cookies[BIND_COOKIE]) return fail('This sign-in request expired or was started in another browser. Start again from Claude.');
    if (req.query.error || !req.query.code) return fail(req.query.error === 'access_denied' ? 'Sign-in was cancelled.' : `Google error: ${req.query.error ?? 'no code'}`);

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: req.query.code,
        client_id: google.clientId(),
        client_secret: google.clientSecret(),
        redirect_uri: `${origin(req)}${MCP_PATH}/google/callback`,
        grant_type: 'authorization_code',
      }),
    });
    const tokens = (await tokenRes.json()) as { id_token?: string; error_description?: string };
    if (!tokenRes.ok || !tokens.id_token) return fail(`Google sign-in failed: ${tokens.error_description ?? tokenRes.status}`);
    // ID token received directly from Google's token endpoint over TLS (OIDC Core §3.1.3.7): validate claims.
    const c = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString('utf8'));
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(c.iss) || c.aud !== google.clientId() || c.exp * 1000 < Date.now() || c.nonce !== st.nonce)
      return fail('Invalid Google ID token.');
    const email = String(c.email ?? '').toLowerCase();
    const domains = google.allowedDomains();
    if (!email || !c.email_verified) return fail('Your Google account has no verified email.');
    if (domains.length && !(c.hd && domains.includes(String(c.hd).toLowerCase()) && domains.includes(email.split('@')[1])))
      return fail(`Use your ${domains.join(' / ')} Google account.`);

    // Only existing, active, human Tasklane users. New accounts are created by signing in to Tasklane itself.
    const user = get<{ id: string; name: string }>('SELECT id, name FROM users WHERE lower(email) = ? AND active = 1 AND is_bot = 0', [email]);
    if (!user) return fail(`${email} has no active Tasklane account. Sign in to Tasklane itself once, then try again.`);

    const client = clientById(st.params.client_id);
    if (!client) return fail('Unknown client.');
    const ticket = sign({ params: st.params, bind: st.bind, user_id: user.id }, REQUEST_TTL_S);
    return page(
      reply,
      200,
      'Connect to Tasklane',
      `<h1>Connect ${esc(client.name)} to Tasklane?</h1>
<p>Signed in as <b>${esc(user.name)}</b> (${esc(email)}).</p>
<p><b>${esc(client.name)}</b> will be able to see and change the projects and issues you can access, acting as you.</p>
<p>Disconnect it any time under Tasklane → Profile → API tokens.</p>
<form method="post" action="${MCP_PATH}/authorize/approve"><input type="hidden" name="ticket" value="${esc(ticket)}">
<div class="row"><button name="decision" value="deny">Cancel</button><button class="primary" name="decision" value="allow">Allow</button></div></form>`,
    );
  });

  // --- consent decision ---
  app.post(`${MCP_PATH}/authorize/approve`, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    const t = verify<{ params: AuthParams; bind: string; user_id: string }>(body.ticket);
    if (!t || t.bind !== req.cookies[BIND_COOKIE]) return page(reply, 400, 'Expired', '<h1>This request expired</h1><p>Start again from Claude.</p>');
    reply.clearCookie(BIND_COOKIE, { path: MCP_PATH });
    const u = new URL(t.params.redirect_uri);
    if (t.params.state) u.searchParams.set('state', t.params.state);
    if (body.decision !== 'allow') {
      u.searchParams.set('error', 'access_denied');
      return reply.redirect(u.toString(), 303);
    }
    const code = randomToken(32);
    codes.set(code, { ...t.params, user_id: t.user_id, expires: Date.now() + CODE_TTL_MS });
    for (const [k, v] of codes) if (v.expires < Date.now()) codes.delete(k);
    u.searchParams.set('code', code);
    return reply.redirect(u.toString(), 303);
  });

  // --- token endpoint ---
  app.post(`${MCP_PATH}/token`, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    let clientId = body.client_id;
    const basic = req.headers.authorization;
    if (!clientId && basic?.startsWith('Basic ')) clientId = decodeURIComponent(Buffer.from(basic.slice(6), 'base64').toString().split(':')[0]);
    const client = clientById(clientId);
    if (!client || !clientAuthenticated(req, client, body)) return oauthError(reply, 401, 'invalid_client');

    if (body.grant_type === 'authorization_code') {
      const entry = body.code ? codes.get(body.code) : undefined;
      if (body.code) codes.delete(body.code);
      if (!entry || entry.expires < Date.now()) return oauthError(reply, 400, 'invalid_grant', 'Code unknown, expired or already used');
      if (entry.client_id !== client.id || entry.redirect_uri !== body.redirect_uri) return oauthError(reply, 400, 'invalid_grant', 'client_id or redirect_uri mismatch');
      if (!body.code_verifier || s256(body.code_verifier) !== entry.code_challenge) return oauthError(reply, 400, 'invalid_grant', 'PKCE verification failed');
      const user = get('SELECT 1 FROM users WHERE id = ? AND active = 1', [entry.user_id]);
      if (!user) return oauthError(reply, 400, 'invalid_grant', 'User is no longer active');
      return issueTokens(reply, entry.user_id, client, entry.scope);
    }

    if (body.grant_type === 'refresh_token') {
      const row = body.refresh_token
        ? get<{ id: string; user_id: string; refresh_expires_at: string }>(
            `SELECT id, user_id, refresh_expires_at FROM api_tokens WHERE kind = 'oauth' AND refresh_hash = ? AND oauth_client_id = ?`,
            [sha256(body.refresh_token), client.id],
          )
        : undefined;
      if (!row || row.refresh_expires_at < now()) return oauthError(reply, 400, 'invalid_grant', 'Refresh token unknown or expired');
      run('DELETE FROM api_tokens WHERE id = ?', [row.id]); // rotate
      if (!get('SELECT 1 FROM users WHERE id = ? AND active = 1', [row.user_id])) return oauthError(reply, 400, 'invalid_grant', 'User is no longer active');
      return issueTokens(reply, row.user_id, client, 'mcp');
    }

    return oauthError(reply, 400, 'unsupported_grant_type');
  });

  // Anything else under the public prefix is a 404, never the SPA fallback (index.html must not leak publicly).
  app.all(`${MCP_PATH}/*`, async (_req, reply) => reply.code(404).send({ error: 'Not found' }));

  // --- MCP endpoint (stateless Streamable HTTP; JSON responses) ---
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: MCP_PATH,
    handler: async (req, reply) => {
      const auth = req.headers.authorization;
      const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      // Only connector (OAuth) tokens are accepted here, never long-lived personal tl_ tokens.
      const ok =
        token &&
        get(
          `SELECT 1 FROM api_tokens t JOIN users u ON u.id = t.user_id
            WHERE t.token_hash = ? AND t.kind = 'oauth' AND t.expires_at > ? AND u.active = 1`,
          [sha256(token), now()],
        );
      if (!ok) {
        return reply
          .code(401)
          .header('www-authenticate', `Bearer resource_metadata="${origin(req)}/.well-known/oauth-protected-resource${MCP_PATH}", scope="mcp"`)
          .send({ error: 'invalid_token' });
      }
      if (req.method !== 'POST') return reply.code(405).header('allow', 'POST').send({ error: 'Method not allowed (stateless server)' });

      const api: ApiFn = async (method, path, body) => {
        const res = await app.inject({
          method: method as any,
          url: path,
          headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
          payload: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return parseApiResponse(method, path, res.statusCode, res.body);
      };
      const server = new McpServer({ name: 'tasklane', version: '0.2.0' });
      registerTasklaneTools(server, api, config.baseUrl, { exclude: REMOTE_EXCLUDED_TOOLS });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      reply.raw.on('close', () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      reply.hijack();
      await transport.handleRequest(req.raw, reply.raw, req.body);
    },
  });
}
