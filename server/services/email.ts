import { get, update } from '../db.ts';
import { config } from '../config.ts';

/**
 * Email notifications, sent through an HTTP mail relay you run (MAILER_URL, MAILER_API_KEY).
 *
 * Relay contract: POST <MAILER_URL>/send with header `X-API-Key: <MAILER_API_KEY>` and JSON body
 * `{ to: string[], subject, html, text, from_name }`; any 2xx JSON response counts as sent.
 *
 * Every in-app notification (the Inbox) can also go out by email. Two gates decide whether it does:
 *   1. Rollout allowlist: TASKLANE_EMAIL_USERS (comma-separated emails, or `*` for everyone).
 *      Users outside it never get email and see the settings page as "not enabled yet".
 *   2. The user's own preferences (users.email_prefs): a master switch plus one switch per kind.
 */

export const EMAIL_KINDS = [
  { id: 'assigned', label: 'Assigned to me', hint: 'Someone assigns you an issue (on create or later).' },
  { id: 'mention', label: 'Mentioned', hint: 'Someone @mentions you in a comment.' },
  { id: 'comment', label: 'Comments on issues I watch', hint: 'New comments on issues you created, are assigned to, commented on or watch.' },
  { id: 'state', label: 'Status changes on issues I watch', hint: 'An issue you watch moves to another state.' },
  {
    id: 'updated',
    label: 'Other changes on issues I watch',
    hint: 'Title, description, priority, dates, estimate, sprint, labels, parent or assignees change on an issue you watch.',
  },
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number]['id'];

export interface EmailPrefs {
  enabled: boolean;
  kinds: Record<EmailKind, boolean>;
}

const DEFAULT_PREFS: EmailPrefs = { enabled: true, kinds: { assigned: true, mention: true, comment: true, state: true, updated: true } };

export const mailer = {
  url: () => (process.env.MAILER_URL ?? '').replace(/\/$/, ''),
  apiKey: () => process.env.MAILER_API_KEY ?? '',
  fromName: () => process.env.TASKLANE_EMAIL_FROM_NAME ?? 'Tasklane',
  configured: () => !!(process.env.MAILER_URL && process.env.MAILER_API_KEY),
};

/** Whether email notifications are rolled out to this user at all. */
export function emailAllowed(email: string): boolean {
  const list = (process.env.TASKLANE_EMAIL_USERS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes('*') || list.includes(email.toLowerCase());
}

export function parsePrefs(raw: string | null | undefined): EmailPrefs {
  let p: Partial<EmailPrefs> = {};
  try {
    p = raw ? JSON.parse(raw) : {};
  } catch {
    /* fall back to defaults */
  }
  const kinds = { ...DEFAULT_PREFS.kinds };
  for (const k of EMAIL_KINDS) if (typeof p.kinds?.[k.id] === 'boolean') kinds[k.id] = p.kinds[k.id];
  return { enabled: typeof p.enabled === 'boolean' ? p.enabled : DEFAULT_PREFS.enabled, kinds };
}

export function savePrefs(userId: string, prefs: EmailPrefs) {
  update('users', userId, { email_prefs: JSON.stringify(prefs) });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function render(opts: { heading: string; message: string; link?: string; linkLabel?: string }) {
  const settings = `${config.baseUrl}/settings/notifications`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e4e7;border-radius:10px">
<tr><td style="padding:20px 24px 0;font-size:13px;color:#71717a;font-weight:600;letter-spacing:.02em">TASKLANE</td></tr>
<tr><td style="padding:8px 24px 0;font-size:17px;font-weight:600">${esc(opts.heading)}</td></tr>
<tr><td style="padding:10px 24px 0;font-size:14px;line-height:1.5;white-space:pre-wrap">${esc(opts.message)}</td></tr>
${opts.link ? `<tr><td style="padding:18px 24px 0"><a href="${esc(opts.link)}" style="display:inline-block;background:#6366f1;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:9px 16px;border-radius:6px">${esc(opts.linkLabel ?? 'Open in Tasklane')}</a></td></tr>` : ''}
<tr><td style="padding:22px 24px 20px;font-size:12px;color:#a1a1aa">You get this because of your Tasklane email settings. <a href="${esc(settings)}" style="color:#71717a">Change which emails you receive</a>.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${opts.heading}\n\n${opts.message}\n${opts.link ? `\n${opts.link}\n` : ''}\n—\nChange which emails you receive: ${settings}\n`;
  return { html, text };
}

export async function sendEmail(to: string, subject: string, body: { html: string; text: string }) {
  if (!mailer.configured()) throw new Error('Email relay is not configured (MAILER_URL / MAILER_API_KEY)');
  const res = await fetch(`${mailer.url()}/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': mailer.apiKey() },
    body: JSON.stringify({ to: [to], subject, html: body.html, text: body.text, from_name: mailer.fromName() }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Mailer responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as { status: string; message_id: string };
}

const SUBJECT_VERB: Record<EmailKind, string> = { assigned: 'Assigned', mention: 'Mentioned', comment: 'New comment', state: 'Status changed', updated: 'Updated' };

/** Called for every in-app notification; emails it if the recipient is allowlisted and opted in. Never throws. */
export function emailNotification(userId: string, issueId: string | null, kind: string, message: string) {
  if (!mailer.configured()) return;
  if (!EMAIL_KINDS.some((k) => k.id === kind)) return;
  const user = get<{ email: string; active: number; is_bot: number; email_prefs: string | null }>('SELECT email, active, is_bot, email_prefs FROM users WHERE id = ?', [userId]);
  if (!user || !user.active || user.is_bot || !emailAllowed(user.email)) return;
  const prefs = parsePrefs(user.email_prefs);
  if (!prefs.enabled || !prefs.kinds[kind as EmailKind]) return;

  const issue = issueId
    ? get<{ key: string; title: string }>(`SELECT p.key || '-' || i.number AS key, i.title FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?`, [issueId])
    : undefined;
  const subject = issue ? `[${issue.key}] ${SUBJECT_VERB[kind as EmailKind]}: ${issue.title}` : `[Tasklane] ${message.slice(0, 100)}`;
  const body = render({
    heading: issue ? `${issue.key}: ${issue.title}` : 'Tasklane notification',
    message,
    link: issue ? `${config.baseUrl}/issue/${issue.key}` : config.baseUrl,
    linkLabel: issue ? `Open ${issue.key}` : 'Open Tasklane',
  });
  sendEmail(user.email, subject, body).catch((err) => console.warn('[email]', user.email, kind, err.message));
}

export function sendTestEmail(to: string) {
  return sendEmail(
    to,
    '[Tasklane] Test email',
    render({ heading: 'Email notifications work', message: 'This is a test email from Tasklane. Notifications you opted into will arrive like this.', link: `${config.baseUrl}/settings/notifications`, linkLabel: 'Email settings' }),
  );
}
