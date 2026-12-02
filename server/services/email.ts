import { get, update } from '../db.ts';
import { config } from '../config.ts';

/**
 * Email notifications. Two ways out, picked by configuration:
 *   - NOTIFICATION_SERVICE_URL + NOTIFICATION_SERVICE_API_KEY: through a templating notification service
 *     (POST /notification/v1/, `apikey` header), which wraps the content in its own shared, branded
 *     template (NOTIFICATION_SERVICE_TEMPLATE) and delivers it. Preferred when set.
 *   - MAILER_URL + MAILER_API_KEY: straight to an HTTP mail relay you run, with Tasklane's own standalone
 *     layout. Relay contract: POST <MAILER_URL>/send with header `X-API-Key: <MAILER_API_KEY>` and JSON
 *     body `{ to: string[], subject, html, text, from_name }`; any 2xx JSON response counts as sent.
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
    hint: 'Title, description, priority, dates, estimate, sprint, labels, epic or assignees change on an issue you watch.',
  },
  {
    id: 'weekly',
    label: 'Weekly summary',
    hint: 'Every Monday morning: what you got done last week. Story points, finished tickets, moved work and comments that mention you.',
  },
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number]['id'];

export interface EmailPrefs {
  enabled: boolean;
  kinds: Record<EmailKind, boolean>;
}

const DEFAULT_PREFS: EmailPrefs = { enabled: true, kinds: { assigned: true, mention: true, comment: true, state: true, updated: true, weekly: true } };

// NOTIFICATION_SERVICE_* are the canonical names; the shorter
// NOTIFICATION_* are accepted too. The URL may be the service root or the full endpoint.
const nsUrl = () => (process.env.NOTIFICATION_SERVICE_URL || process.env.NOTIFICATION_URL || '').trim();
const nsKey = () => (process.env.NOTIFICATION_SERVICE_API_KEY || process.env.NOTIFICATION_API_KEY || '').trim();
const notificationService = {
  endpoint: () => `${nsUrl().replace(/\/+$/, '').replace(/\/notification\/v1$/, '')}/notification/v1/`,
  apiKey: nsKey,
  template: () => process.env.NOTIFICATION_SERVICE_TEMPLATE || process.env.NOTIFICATION_TEMPLATE || 'tasklane-message',
  configured: () => !!(nsUrl() && nsKey()),
};

export const mailer = {
  url: () => (process.env.MAILER_URL ?? '').replace(/\/$/, ''),
  apiKey: () => process.env.MAILER_API_KEY ?? '',
  fromName: () => process.env.TASKLANE_EMAIL_FROM_NAME ?? 'Tasklane',
  /** Whether mail can go out at all, by either route. */
  configured: () => notificationService.configured() || !!(process.env.MAILER_URL && process.env.MAILER_API_KEY),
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

// A muted indigo: the #4f46e5 the app uses on screen, and the earlier #342f8b, read as too bright across a whole email.
const BRAND = '#464280';
const MUTED = '#71717a';

/**
 * What an email says about one event, structured so the layout can put the action on its own line
 * and each changed value on a line of its own, in bold. Events without it fall back to the plain
 * in-app message.
 */
export interface EmailDetail {
  /** What happened, as one sentence without the issue key: "Ana López changed the status". */
  action: string;
  /** One line per changed field. `value` is the new value (bold), `from` the previous one. */
  lines?: { label: string; value: string; from?: string }[];
  /** Free text belonging to the action (a comment), shown as a quote. */
  quote?: string;
  /** What changed inside a long text (the description): removed and added lines, in reading order. */
  diff?: TextDiff;
}

export interface TextDiff {
  label: string;
  lines: { op: '-' | '+'; text: string }[];
  /** Changed lines left out because the email would get too long. */
  more: number;
}

const DIFF_MAX_LINES = 14;
const DIFF_MAX_CHARS = 280;

/**
 * Line diff of two texts for an email: only the lines that were removed or added, in reading order, capped. Blank
 * lines and trailing whitespace are ignored, so re-saving from the rich editor does not show up as a change.
 * Returns null when nothing a reader would notice changed.
 */
export function textDiff(label: string, before: string, after: string): TextDiff | null {
  const split = (t: string) => t.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  let a = split(before);
  let b = split(after);
  // Common head and tail first; the table below then only covers the part that differs.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  a = a.slice(head, a.length - tail);
  b = b.slice(head, b.length - tail);
  const out: TextDiff['lines'] = [];
  if (a.length * b.length > 250_000) {
    // Two very long rewrites: an exact diff is not worth the work, list old then new.
    out.push(...a.map((text) => ({ op: '-' as const, text })), ...b.map((text) => ({ op: '+' as const, text })));
  } else {
    // Longest common subsequence, then walk it front to back.
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        i++;
        j++;
      } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) out.push({ op: '-', text: a[i++] });
      else out.push({ op: '+', text: b[j++] });
    }
  }
  if (!out.length) return null;
  const clip = (t: string) => (t.length > DIFF_MAX_CHARS ? `${t.slice(0, DIFF_MAX_CHARS)}…` : t);
  return { label, lines: out.slice(0, DIFF_MAX_LINES).map((l) => ({ op: l.op, text: clip(l.text) })), more: Math.max(0, out.length - DIFF_MAX_LINES) };
}

/** Removed lines struck through on red, added lines on green; the colours carry no meaning the +/- signs do not. */
function diffHtml(d: TextDiff): string {
  const row = (l: TextDiff['lines'][number]) =>
    `<tr><td valign="top" style="padding:3px 8px;font-size:13px;line-height:1.5;font-family:Menlo,Consolas,monospace;color:${l.op === '-' ? '#b91c1c' : '#15803d'};background:${l.op === '-' ? '#fef2f2' : '#f0fdf4'}">${l.op === '-' ? '&minus;' : '+'}</td>` +
    `<td valign="top" style="padding:3px 10px 3px 0;font-size:13px;line-height:1.5;color:${l.op === '-' ? '#7f1d1d' : '#14532d'};background:${l.op === '-' ? '#fef2f2' : '#f0fdf4'};${l.op === '-' ? 'text-decoration:line-through;' : ''}word-break:break-word">${esc(l.text)}</td></tr>`;
  return (
    `<p style="margin:16px 0 6px;font-size:13px;line-height:1.5;color:${MUTED}">${esc(d.label)}</p>` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;border:1px solid #e4e4e7">${d.lines.map(row).join('')}</table>` +
    (d.more ? `<p style="margin:6px 0 0;font-size:12px;line-height:1.5;color:${MUTED}">… and ${d.more} more changed line${d.more === 1 ? '' : 's'}. Open the issue to see everything.</p>` : '')
  );
}

export interface EmailBody {
  /** Complete standalone document, for the direct mail relay route. */
  html: string;
  /** Content only, for notification-service: its template supplies the page, logo band and footer. */
  content: string;
  text: string;
  /**
   * Pictures shown inside the message, referenced from the HTML as `cid:<cid>`. They are sent as attachments with a
   * `content_id`; a relay that does not know the field would deliver them as ordinary attachments.
   */
  images?: { cid: string; filename: string; contentType: string; content: string }[];
}

/** The event itself: action line, then `Label: old → **new**` rows, then the quoted comment. Inline styles only. */
function detailHtml(d: EmailDetail): string {
  const rows = (d.lines ?? [])
    .map(
      (l) =>
        `<tr><td valign="top" style="padding:6px 18px 6px 0;font-size:13px;line-height:1.5;color:${MUTED};white-space:nowrap">${esc(l.label)}</td>` +
        `<td valign="top" style="padding:6px 0;font-size:14px;line-height:1.5;color:#18181b">${l.from !== undefined ? `<span style="color:${MUTED}">${esc(l.from)} &rarr; </span>` : ''}<strong style="font-weight:bold;color:#18181b">${esc(l.value)}</strong></td></tr>`,
    )
    .join('');
  return (
    `<p style="margin:0;font-size:14px;line-height:1.55;color:#3f3f46">${esc(d.action)}</p>` +
    (rows ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:12px 0 0;border-collapse:collapse">${rows}</table>` : '') +
    (d.quote
      ? `<p style="margin:14px 0 0;padding:12px 16px;border-left:3px solid #c7d2fe;background:#f4f4f5;font-size:14px;line-height:1.55;color:#27272a;white-space:pre-wrap">${esc(d.quote)}</p>`
      : '') +
    (d.diff ? diffHtml(d.diff) : '')
  );
}

function detailText(d: EmailDetail): string {
  const lines = (d.lines ?? []).map((l) => `${l.label}: ${l.from !== undefined ? `${l.from} → ` : ''}${l.value}`);
  const diff = d.diff ? ['', `${d.diff.label}:`, ...d.diff.lines.map((l) => `${l.op} ${l.text}`), ...(d.diff.more ? [`… and ${d.diff.more} more changed line${d.diff.more === 1 ? '' : 's'}`] : [])] : [];
  return [d.action, ...lines, ...(d.quote ? ['', d.quote] : []), ...diff].join('\n');
}

/** Exported for the tests and for previewing the layout; callers send through `emailNotification`. */
export function render(opts: { heading: string; message: string; detail?: EmailDetail; link?: string; linkLabel?: string }): EmailBody {
  const settings = `${config.baseUrl}/settings/notifications`;
  const button = (pad: string) =>
    opts.link
      ? `<a href="${esc(opts.link)}" style="display:inline-block;background:${BRAND};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:${pad};border-radius:6px">${esc(opts.linkLabel ?? 'Open in Tasklane')}</a>`
      : '';
  const event = opts.detail
    ? detailHtml(opts.detail)
    : `<p style="margin:0;font-size:14px;line-height:1.55;color:#27272a;white-space:pre-wrap">${esc(opts.message)}</p>`;
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e4e7;border-radius:10px">
<tr><td style="padding:28px 32px 0;font-size:13px;color:${MUTED};font-weight:600;letter-spacing:.02em">TASKLANE</td></tr>
<tr><td style="padding:10px 32px 0;font-size:17px;line-height:1.35;font-weight:600">${esc(opts.heading)}</td></tr>
<tr><td style="padding:16px 32px 0">${event}</td></tr>
${opts.link ? `<tr><td style="padding:24px 32px 0">${button('10px 18px')}</td></tr>` : ''}
<tr><td style="padding:28px 32px 28px;font-size:12px;line-height:1.5;color:#a1a1aa">You get this because of your Tasklane email settings. <a href="${esc(settings)}" style="color:${MUTED}">Change which emails you receive</a>.</td></tr>
</table></td></tr></table></body></html>`;
  // Every link carries its own colour: the shared template styles bare links in its body orange.
  const content = `<p style="margin:0 0 12px;font-size:20px;line-height:1.2;font-weight:bold;letter-spacing:.04em;color:${BRAND}">TASKLANE</p>
<p style="margin:0 0 18px;font-size:18px;line-height:1.35;font-weight:bold;color:#18181b">${esc(opts.heading)}</p>
${event}
${opts.link ? `<p style="margin:28px 0 0">${button('10px 18px')}</p>` : ''}
<p style="margin:36px 0 0;padding-top:16px;border-top:1px solid #e4e4e7;font-size:12px;line-height:1.5;color:${MUTED}">You get this because of your Tasklane email settings. <a href="${esc(settings)}" style="color:${BRAND};text-decoration:underline">Change which emails you receive</a>.</p>`;
  const text = `${opts.heading}\n\n${opts.detail ? detailText(opts.detail) : opts.message}\n${opts.link ? `\n${opts.link}\n` : ''}\n—\nChange which emails you receive: ${settings}\n`;
  return { html, content, text };
}

export async function sendEmail(to: string, subject: string, body: EmailBody): Promise<{ status: string; message_id: string }> {
  const attachments = body.images?.length ? body.images.map((i) => ({ filename: i.filename, content: i.content, content_type: i.contentType, content_id: i.cid })) : undefined;
  if (notificationService.configured()) {
    const res = await fetch(notificationService.endpoint(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: notificationService.apiKey() },
      body: JSON.stringify({
        channels: [{ type: 'email', to: [to], fromName: mailer.fromName() }],
        data: { template: notificationService.template(), subject, mailBody: body.content, text: body.text },
        ...(attachments ? { attachments } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Notification service responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const out = (await res.json()) as { success?: boolean; messageId?: string };
    return { status: 'sent', message_id: out.messageId ?? '' };
  }
  if (!mailer.configured()) throw new Error('Email is not configured (NOTIFICATION_SERVICE_URL / NOTIFICATION_SERVICE_API_KEY, or MAILER_URL / MAILER_API_KEY)');
  const res = await fetch(`${mailer.url()}/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': mailer.apiKey() },
    body: JSON.stringify({ to: [to], subject, html: body.html, text: body.text, from_name: mailer.fromName(), ...(attachments ? { attachments } : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Mailer responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as { status: string; message_id: string };
}

const SUBJECT_VERB: Record<EmailKind, string> = { assigned: 'Assigned', mention: 'Mentioned', comment: 'New comment', state: 'Status changed', updated: 'Updated', weekly: 'Weekly summary' };

/** Called for every in-app notification; emails it if the recipient is allowlisted and opted in. Never throws. */
export function emailNotification(userId: string, issueId: string | null, kind: string, message: string, detail?: EmailDetail) {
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
    detail,
    link: issue ? `${config.baseUrl}/issue/${issue.key}` : config.baseUrl,
    linkLabel: issue ? `Open ${issue.key}` : 'Open Tasklane',
  });
  sendEmail(user.email, subject, body).catch((err) => console.warn('[email]', user.email, kind, err.message));
}

export function sendTestEmail(to: string) {
  return sendEmail(
    to,
    '[Tasklane] Test email',
    render({
      heading: 'Email notifications work',
      message: 'This is a test email from Tasklane. Notifications you opted into will arrive like this.',
      detail: {
        action: 'This is a test email from Tasklane. Notifications you opted into will arrive like this:',
        lines: [
          { label: 'Status', from: 'In Progress', value: 'Done' },
          { label: 'Priority', from: 'medium', value: 'high' },
        ],
      },
      link: `${config.baseUrl}/settings/notifications`, linkLabel: 'Email settings',
    }),
  );
}
