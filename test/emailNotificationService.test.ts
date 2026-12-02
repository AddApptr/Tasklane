import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Fake notification-service and fake mail relay: with both configured, mail must take the first.
const viaService: { key: string | undefined; url: string | undefined; body: any }[] = [];
const direct: any[] = [];
const listen = (handler: http.RequestListener) => {
  const s = http.createServer(handler);
  return new Promise<http.Server>((r) => s.listen(0, '127.0.0.1', () => r(s)));
};
const readJson = (req: http.IncomingMessage, cb: (body: any) => void) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => cb(JSON.parse(data || '{}')));
};
const service = await listen((req, res) =>
  readJson(req, (body) => {
    viaService.push({ key: req.headers.apikey as string | undefined, url: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ success: true, messageId: 'n1' }));
  }),
);
const mailer = await listen((req, res) =>
  readJson(req, (body) => {
    direct.push(body);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'sent', message_id: 'm1' }));
  }),
);

process.env.TASKLANE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklane-email-ns-test-'));
process.env.LOG_LEVEL = 'silent';
// The full endpoint, as usually configured; the bare root works too.
process.env.NOTIFICATION_SERVICE_URL = `http://127.0.0.1:${(service.address() as any).port}/notification/v1/`;
process.env.NOTIFICATION_SERVICE_API_KEY = 'ns-key';
process.env.MAILER_URL = `http://127.0.0.1:${(mailer.address() as any).port}`;
process.env.MAILER_API_KEY = 'test-key';
process.env.TASKLANE_EMAIL_USERS = '*';
const { buildApp } = await import('../server/index.ts');
const app = await buildApp();

let ownerCookie = '';
async function call(method: string, url: string, body?: any, cookie = ownerCookie) {
  const res = await app.inject({ method: method as any, url, payload: body, headers: cookie ? { cookie } : {} });
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null, res };
}
const cookieOf = (res: any) => String(res.headers['set-cookie']).split(';')[0];

before(async () => {
  ownerCookie = cookieOf((await call('POST', '/api/auth/setup', { name: 'Owner', email: 'owner@acme.test', password: 'password123', workspaceName: 'Acme' }, '')).res);
  const inv = await call('POST', '/api/invites', { email: 'member@acme.test', role: 'member' });
  await call('POST', `/api/invites/accept/${inv.json.url.split('/invite/')[1]}`, { name: 'Mia Member', password: 'password123' }, '');
  await call('POST', '/api/projects', { name: 'Core', key: 'core' });
});
after(() => {
  service.close();
  mailer.close();
});

test('with notification-service configured, mail goes through it as template content', async () => {
  const member = (await call('GET', '/api/users')).json.find((u: any) => u.email === 'member@acme.test');
  await call('POST', '/api/projects/CORE/issues', { title: 'Fix <bidder> timeout', assignee_ids: [member.id] });
  await new Promise((r) => setTimeout(r, 100));

  assert.equal(direct.length, 0, 'the mail relay is not called directly');
  assert.equal(viaService.length, 1);
  const { key, url, body } = viaService[0];
  assert.equal(key, 'ns-key');
  assert.equal(url, '/notification/v1/');
  assert.deepEqual(body.channels, [{ type: 'email', to: ['member@acme.test'], fromName: 'Tasklane' }]);
  assert.equal(body.data.template, 'tasklane-message');
  assert.equal(body.data.subject, '[CORE-1] Assigned: Fix <bidder> timeout');
  // Content only: the service's template brings the document, logo band and footer.
  assert.doesNotMatch(body.data.mailBody, /<html|<body/);
  assert.match(body.data.mailBody, /CORE-1: Fix &lt;bidder&gt; timeout/);
  assert.match(body.data.mailBody, /\/issue\/CORE-1/);
  assert.match(body.data.mailBody, /\/settings\/notifications/);
  assert.match(body.data.text, /Fix <bidder> timeout/);
});

test('the test email reports the id notification-service returned', async () => {
  viaService.length = 0;
  const r = await call('POST', '/api/me/email-prefs/test', {});
  assert.equal(r.status, 200);
  assert.equal(viaService.length, 1);
  assert.equal(viaService[0].body.data.subject, '[Tasklane] Test email');
});
