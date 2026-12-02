// Remote MCP connector: OAuth 2.1 (DCR + PKCE + Google consent) and the Streamable HTTP endpoint.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-mcp-test-'));
process.env.TASKLANE_DATA_DIR = dir;
process.env.LOG_LEVEL = 'silent';
process.env.GOOGLE_CLIENT_ID = 'gid.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'gsecret';
process.env.TASKLANE_GOOGLE_DOMAINS = 'acme.test';
process.env.TASKLANE_PASSWORD_LOGIN = 'true';
const { buildApp } = await import('../server/index.ts');
const { run } = await import('../server/db.ts');
const app = await buildApp();

const HOST = { host: 'mcp.example.com', 'x-forwarded-proto': 'https' };
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
let ownerCookie = '';
let personalToken = '';

// Fake Google: the token endpoint returns an ID token for whatever email the test sets.
let googleEmail = 'owner@acme.test';
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  if (String(url) === 'https://oauth2.googleapis.com/token') {
    const nonce = (globalThis as any).__nonce;
    const claims = { iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, exp: Date.now() / 1000 + 300, nonce, email: googleEmail, email_verified: true, hd: googleEmail.split('@')[1], sub: '123' };
    const jwt = ['{}', JSON.stringify(claims), 'sig'].map((p) => Buffer.from(p).toString('base64url')).join('.');
    return new Response(JSON.stringify({ id_token: jwt }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, init);
}) as typeof fetch;

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

before(async () => {
  const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' } });
  ownerCookie = String(setup.headers['set-cookie']).split(';')[0];
  await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Core', key: 'CORE' }, headers: { cookie: ownerCookie } });
  personalToken = (await app.inject({ method: 'POST', url: '/api/me/tokens', payload: { name: 'cli' }, headers: { cookie: ownerCookie } })).json().token;
});

async function register() {
  const r = await app.inject({ method: 'POST', url: '/tasklane/mcp/register', headers: HOST, payload: { client_name: 'Claude', redirect_uris: [REDIRECT] } });
  assert.equal(r.statusCode, 201);
  return r.json().client_id as string;
}

/** Runs authorize → Google → consent → approve and returns the redirect back to the client. */
async function consent(clientId: string, verifier: string, decision = 'allow') {
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const qs = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' });
  const a = await app.inject({ method: 'GET', url: `/tasklane/mcp/authorize?${qs}`, headers: HOST });
  assert.equal(a.statusCode, 302);
  const g = new URL(a.headers.location as string);
  assert.equal(g.host, 'accounts.google.com');
  assert.equal(g.searchParams.get('redirect_uri'), 'https://mcp.example.com/tasklane/mcp/google/callback');
  (globalThis as any).__nonce = g.searchParams.get('nonce');
  const bind = String(a.headers['set-cookie']).split(';')[0];

  const cb = await app.inject({ method: 'GET', url: `/tasklane/mcp/google/callback?${new URLSearchParams({ code: 'gcode', state: g.searchParams.get('state')! })}`, headers: { ...HOST, cookie: bind } });
  if (cb.statusCode !== 200) return { consentStatus: cb.statusCode, body: cb.body };
  const ticket = cb.body.match(/name="ticket" value="([^"]+)"/)![1];

  const ap = await app.inject({ method: 'POST', url: '/tasklane/mcp/authorize/approve', headers: { ...HOST, ...FORM, cookie: bind }, payload: form({ ticket, decision }) });
  assert.equal(ap.statusCode, 303);
  return { consentStatus: 200, back: new URL(ap.headers.location as string) };
}

async function rpc(token: string, method: string, params: any = {}) {
  const r = await app.inject({
    method: 'POST',
    url: '/tasklane/mcp',
    headers: { ...HOST, authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
  return r;
}

test('discovery metadata', async () => {
  const pr = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource/tasklane/mcp', headers: HOST });
  assert.equal(pr.json().resource, 'https://mcp.example.com/tasklane/mcp');
  const as = await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server/tasklane/mcp', headers: HOST });
  assert.equal(as.json().token_endpoint, 'https://mcp.example.com/tasklane/mcp/token');
  assert.deepEqual(as.json().code_challenge_methods_supported, ['S256']);
});

test('unauthenticated MCP calls get 401 with resource metadata; personal tokens are refused', async () => {
  const r = await app.inject({ method: 'POST', url: '/tasklane/mcp', headers: HOST, payload: {} });
  assert.equal(r.statusCode, 401);
  assert.match(String(r.headers['www-authenticate']), /resource_metadata="https:\/\/mcp\.example\.com\/\.well-known\/oauth-protected-resource\/tasklane\/mcp"/);
  assert.equal((await rpc(personalToken, 'tools/list')).statusCode, 401);
});

test('unknown connector paths are a plain 404, not the SPA', async () => {
  const r = await app.inject({ method: 'GET', url: '/tasklane/mcp/anything', headers: HOST });
  assert.equal(r.statusCode, 404);
  assert.deepEqual(r.json(), { error: 'Not found' });
});

test('registration only accepts allowlisted redirect hosts', async () => {
  for (const uri of ['https://evil.example/cb', 'http://claude.ai/cb', 'javascript:alert(1)']) {
    const r = await app.inject({ method: 'POST', url: '/tasklane/mcp/register', headers: HOST, payload: { redirect_uris: [uri] } });
    assert.equal(r.statusCode, 400, uri);
  }
  const loop = await app.inject({ method: 'POST', url: '/tasklane/mcp/register', headers: HOST, payload: { redirect_uris: ['http://localhost:33418/callback'] } });
  assert.equal(loop.statusCode, 201);
});

test('full OAuth flow, MCP tools, refresh rotation and revocation', async () => {
  const clientId = await register();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const { back } = await consent(clientId, verifier);
  assert.equal(back!.origin + back!.pathname, REDIRECT);
  assert.equal(back!.searchParams.get('state'), 'xyz');
  const code = back!.searchParams.get('code')!;

  const bad = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code: 'nope', redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }) });
  assert.equal(bad.json().error, 'invalid_grant');

  const tok = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }) });
  assert.equal(tok.statusCode, 200, tok.body);
  const { access_token, refresh_token } = tok.json();
  assert.match(access_token, /^tlo_/);

  // Codes are one-shot.
  const replay = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }) });
  assert.equal(replay.statusCode, 400);

  const init = await rpc(access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.statusCode, 200, init.body);
  assert.equal(init.json().result.serverInfo.name, 'tasklane');

  const list = await rpc(access_token, 'tools/list');
  const names = list.json().result.tools.map((t: any) => t.name);
  for (const n of ['create_issue', 'search_issues', 'transition_issue', 'add_comment']) assert.ok(names.includes(n), n);
  // Server-side Claude runs can't be started over the public connector (prompt-injection blast radius).
  assert.ok(!names.includes('run_claude'));
  assert.ok(names.includes('get_claude_run'));
  const runCall = await rpc(access_token, 'tools/call', { name: 'run_claude', arguments: { key: 'CORE-1' } });
  assert.ok(runCall.json().error || runCall.json().result?.isError);

  const created = await rpc(access_token, 'tools/call', { name: 'create_issue', arguments: { project: 'CORE', title: 'From claude.ai', type: 'Bug', priority: 'high', assignees: ['me'] } });
  const out = created.json().result;
  assert.ok(!out.isError, out.content[0].text);
  assert.match(out.content[0].text, /Created \*\*CORE-1\*\*/);
  const issue = await app.inject({ method: 'GET', url: '/api/issues/CORE-1', headers: { cookie: ownerCookie } });
  assert.equal(issue.json().title, 'From claude.ai');
  assert.equal(issue.json().priority, 'high');

  const moved = await rpc(access_token, 'tools/call', { name: 'transition_issue', arguments: { key: 'CORE-1', state: 'done' } });
  assert.match(moved.json().result.content[0].text, /CORE-1: .* → \*\*Done\*\*/);

  // Tool errors come back as isError results, not protocol errors.
  const missing = await rpc(access_token, 'tools/call', { name: 'get_issue', arguments: { key: 'CORE-999' } });
  assert.equal(missing.json().result.isError, true);

  // Connector tokens show up in the user's token list.
  const tokens = (await app.inject({ method: 'GET', url: '/api/me/tokens', headers: { cookie: ownerCookie } })).json();
  assert.ok(tokens.some((t: any) => t.kind === 'oauth' && t.name === 'Claude'));

  // Refresh rotates: new pair works, old access + refresh are dead.
  const ref = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'refresh_token', refresh_token, client_id: clientId }) });
  assert.equal(ref.statusCode, 200, ref.body);
  const next = ref.json();
  assert.equal((await rpc(access_token, 'tools/list')).statusCode, 401);
  assert.equal((await rpc(next.access_token, 'tools/list')).statusCode, 200);
  const again = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'refresh_token', refresh_token, client_id: clientId }) });
  assert.equal(again.statusCode, 400);

  // Expired access tokens are refused by the MCP endpoint and the REST API.
  run(`UPDATE api_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'oauth'`);
  assert.equal((await rpc(next.access_token, 'tools/list')).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${next.access_token}` } })).statusCode, 401);

  // Revoking from Settings deletes the token and its refresh token.
  const t = (await app.inject({ method: 'GET', url: '/api/me/tokens', headers: { cookie: ownerCookie } })).json().find((x: any) => x.kind === 'oauth');
  await app.inject({ method: 'DELETE', url: `/api/me/tokens/${t.id}`, headers: { cookie: ownerCookie } });
  const dead = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: clientId }) });
  assert.equal(dead.statusCode, 400);
});

test('wrong PKCE verifier is rejected', async () => {
  const clientId = await register();
  const { back } = await consent(clientId, 'a'.repeat(43));
  const r = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code: back!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: 'b'.repeat(43) }) });
  assert.equal(r.json().error, 'invalid_grant');
});

test('deny returns access_denied to the client', async () => {
  const { back } = await consent(await register(), 'c'.repeat(43), 'deny');
  assert.equal(back!.searchParams.get('error'), 'access_denied');
  assert.equal(back!.searchParams.get('code'), null);
});

test('only existing users from the allowed domain can connect', async () => {
  const clientId = await register();
  googleEmail = 'stranger@acme.test';
  const r1 = await consent(clientId, 'd'.repeat(43));
  assert.equal(r1.consentStatus, 400);
  assert.match(r1.body!, /no active Tasklane account/);
  googleEmail = 'someone@gmail.com';
  const r2 = await consent(clientId, 'd'.repeat(43));
  assert.equal(r2.consentStatus, 400);
  assert.match(r2.body!, /Use your acme\.test Google account/);
  googleEmail = 'owner@acme.test';
});

test('registered clients that never signed in are pruned after a day', async () => {
  const unused = await register();
  const used = await register();
  const { back } = await consent(used, 'e'.repeat(43));
  const tok = await app.inject({ method: 'POST', url: '/tasklane/mcp/token', headers: { ...HOST, ...FORM }, payload: form({ grant_type: 'authorization_code', code: back!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: used, code_verifier: 'e'.repeat(43) }) });
  assert.equal(tok.statusCode, 200);
  run(`UPDATE oauth_clients SET created_at = '2000-01-01T00:00:00.000Z' WHERE id IN (?, ?)`, [unused, used]);
  await register(); // registration triggers the prune
  const left = (await import('../server/db.ts')).all<{ id: string }>('SELECT id FROM oauth_clients WHERE id IN (?, ?)', [unused, used]).map((r) => r.id);
  assert.deepEqual(left, [used]);
});
