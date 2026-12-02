import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TASKLANE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-google-'));
process.env.LOG_LEVEL = 'silent';
process.env.TASKLANE_BASE_URL = 'https://tasklane.example.com';
process.env.GOOGLE_CLIENT_ID = 'client-123.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'secret';
process.env.TASKLANE_GOOGLE_DOMAINS = 'example.com';
process.env.TASKLANE_OWNER_EMAILS = 'boss@example.com';

// Fake Google token endpoint: the auth code is the JSON of the claims we want in the ID token.
let nonceForNext = '';
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  if (String(url) === 'https://oauth2.googleapis.com/token') {
    const code = new URLSearchParams(init.body).get('code')!;
    const claims = { iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, exp: Date.now() / 1000 + 600, nonce: nonceForNext, email_verified: true, sub: 'sub-' + code, ...JSON.parse(Buffer.from(code, 'base64url').toString()) };
    const idToken = ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
    return new Response(JSON.stringify({ id_token: idToken }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  // Fake profile pictures: Google's generated letter tile is a PNG, an uploaded photo a JPEG.
  if (String(url).startsWith('https://lh3.googleusercontent.com/'))
    return new Response('x', { status: 200, headers: { 'content-type': String(url).includes('letter') ? 'image/png' : 'image/jpeg' } });
  return realFetch(url, init);
}) as typeof fetch;

const { buildApp } = await import('../server/index.ts');
const { insert, now, id } = await import('../server/db.ts');
const app = await buildApp();

/** Run start → callback and return the final response. */
async function signIn(claims: Record<string, any>, opts: { invite?: string; tamperState?: boolean } = {}) {
  const start = await app.inject({ method: 'GET', url: `/api/auth/google/start?next=/p/CORE/issues${opts.invite ? `&invite=${opts.invite}` : ''}` });
  assert.equal(start.statusCode, 302);
  const loc = new URL(start.headers.location as string);
  assert.equal(loc.host, 'accounts.google.com');
  assert.equal(loc.searchParams.get('hd'), 'example.com');
  assert.equal(loc.searchParams.get('redirect_uri'), 'https://tasklane.example.com/api/auth/google/callback');
  nonceForNext = loc.searchParams.get('nonce')!;
  const stateCookie = String(start.headers['set-cookie']).split(';')[0];
  const state = opts.tamperState ? 'nope' : loc.searchParams.get('state')!;
  const code = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return app.inject({ method: 'GET', url: `/api/auth/google/callback?code=${code}&state=${state}`, headers: { cookie: stateCookie } });
}
const session = (res: any) => String(res.headers['set-cookie']).split(',').map((c) => c.split(';')[0]).find((c) => c.startsWith('tl_session='))!;
const me = async (cookie: string) => JSON.parse((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).body);

test('status advertises google-only sign-in', async () => {
  const s = JSON.parse((await app.inject({ method: 'GET', url: '/api/auth/status' })).body);
  assert.deepEqual(s.auth, { google: true, password: false, domains: ['example.com'] });
  assert.equal(s.needsSetup, true);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@example.com', password: 'x' } });
  assert.equal(login.statusCode, 403);
  const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'x', email: 'x@example.com', password: 'password123' } });
  assert.equal(setup.statusCode, 403);
});

test('owner email becomes owner; colleagues join as members and land on ?next', async () => {
  const boss = await signIn({ email: 'boss@example.com', hd: 'example.com', name: 'The Boss' });
  assert.equal(boss.statusCode, 302);
  assert.equal(boss.headers.location, '/p/CORE/issues');
  assert.equal((await me(session(boss))).role, 'owner');

  const ana = await signIn({ email: 'Ana@example.com', hd: 'example.com', name: 'Ana López' });
  const anaUser = await me(session(ana));
  assert.equal(anaUser.role, 'member');
  assert.equal(anaUser.email, 'ana@example.com');
  assert.equal(anaUser.name, 'Ana López');

  // Second sign-in reuses the same account.
  const again = await me(session(await signIn({ email: 'ana@example.com', hd: 'example.com', name: 'Ana López' })));
  assert.equal(again.id, anaUser.id);
});

test('personal and foreign accounts are rejected', async () => {
  const gmail = await signIn({ email: 'someone@gmail.com', name: 'X' });
  assert.match(decodeURIComponent(gmail.headers.location as string), /^\/login\?error=Use your example\.com Google account/);
  // Email in the domain but not a Workspace account (no hd) is also rejected.
  const noHd = await signIn({ email: 'spoof@example.com', name: 'X' });
  assert.match(noHd.headers.location as string, /^\/login\?error=/);
  const unverified = await signIn({ email: 'u@example.com', hd: 'example.com', email_verified: false });
  assert.match(decodeURIComponent(unverified.headers.location as string), /no verified email/);
  const badState = await signIn({ email: 'ana@example.com', hd: 'example.com' }, { tamperState: true });
  assert.match(badState.headers.location as string, /^\/login\?error=/);
});

test('invited external guest can sign in with Google; Jira placeholders get claimed', async () => {
  const boss = session(await signIn({ email: 'boss@example.com', hd: 'example.com' }));
  const inv = JSON.parse((await app.inject({ method: 'POST', url: '/api/invites', payload: { email: 'partner@agency.com', role: 'guest' }, headers: { cookie: boss } })).body);
  const token = inv.url.split('/invite/')[1];
  const wrong = await signIn({ email: 'other@agency.com', hd: 'agency.com' }, { invite: token });
  assert.match(decodeURIComponent(wrong.headers.location as string), /This invite is for partner@agency.com/);
  const guest = await signIn({ email: 'partner@agency.com', hd: 'agency.com', name: 'Pat Partner' }, { invite: token });
  assert.equal((await me(session(guest))).role, 'guest');

  const placeholderId = id();
  insert('users', { id: placeholderId, email: 'li@example.com', name: 'Li (Jira)', role: 'member', active: 0, jira_account_id: 'acc-1', created_at: now() });
  const li = await me(session(await signIn({ email: 'li@example.com', hd: 'example.com', name: 'Li Wei' })));
  assert.equal(li.id, placeholderId);
  assert.equal(li.active, 1);
  assert.equal(li.name, 'Li Wei');
});

test('deactivated users stay out', async () => {
  const boss = session(await signIn({ email: 'boss@example.com', hd: 'example.com' }));
  const users = JSON.parse((await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: boss } })).body);
  const ana = users.find((u: any) => u.email === 'ana@example.com');
  await app.inject({ method: 'PATCH', url: `/api/users/${ana.id}`, payload: { active: false }, headers: { cookie: boss } });
  const res = await signIn({ email: 'ana@example.com', hd: 'example.com' });
  assert.match(decodeURIComponent(res.headers.location as string), /deactivated/);
});

test("a real Google photo is kept, Google's generated letter tile is dropped for our initials", async () => {
  const { get } = await import('../server/db.ts');
  const avatar = (email: string) => get<{ avatar_url: string | null }>('SELECT avatar_url FROM users WHERE email = ?', [email])!.avatar_url;
  const photo = 'https://lh3.googleusercontent.com/a/photo=s96-c';
  const tile = 'https://lh3.googleusercontent.com/a/letter=s96-c';
  assert.equal((await signIn({ email: 'photo@example.com', hd: 'example.com', name: 'Has Photo', picture: photo })).statusCode, 302);
  assert.equal(avatar('photo@example.com'), photo);
  assert.equal((await signIn({ email: 'tile@example.com', hd: 'example.com', name: 'No Photo', picture: tile })).statusCode, 302);
  assert.equal(avatar('tile@example.com'), null);
  // Removing the photo later clears a stored one on the next sign-in.
  await signIn({ email: 'photo@example.com', hd: 'example.com', name: 'Has Photo', picture: tile });
  assert.equal(avatar('photo@example.com'), null);
});
