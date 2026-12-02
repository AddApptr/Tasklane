import fs from 'node:fs';
import path from 'node:path';
import { all, get, getSetting, setSetting } from '../db.ts';
import { config } from '../config.ts';
import { emailAllowed, mailer, parsePrefs, sendEmail, type EmailBody } from './email.ts';

/**
 * Weekly summary: one personal email per user on Monday morning about the week before (Monday to Sunday, UTC).
 * It only reports what the person did or what was addressed to them: finished issues and their story points,
 * issues they touched, status moves, comments written and comments they were @mentioned in.
 *
 * Nothing is stored for it: every number is read back from issues, activities, comments and worklogs.
 */

const DAY = 86400_000;

export interface SummaryIssue {
  key: string;
  title: string;
  estimate: number | null;
}

export interface WeeklySummary {
  user: { id: string; name: string; email: string };
  /** Monday 00:00 UTC, inclusive, and the Monday after, exclusive. */
  from: string;
  to: string;
  /** Issues assigned to the user that reached a completed state in the week. */
  completed: SummaryIssue[];
  points: number;
  /** Issues the user worked on themselves; see `counts` for what that includes. */
  workedOn: number;
  /** Status changes the user made on issues assigned to them, one entry per issue: where it started the week and where the user left it. */
  moved: (SummaryIssue & { from: string; to: string })[];
  comments: number;
  /** Comments by others that @mention the user. */
  mentions: { key: string; title: string; by: string; snippet: string }[];
  created: number;
  minutes: number;
  /** The same numbers for the week before, for the "vs. the week before" line under each tile. */
  previous: { points: number; completed: number; workedOn: number; comments: number };
  /** What is assigned to the user and not closed right now. */
  open: { count: number; points: number };
}

/** The Monday-to-Monday window of the last full week before `at`. */
export function lastWeek(at = new Date()): { from: string; to: string } {
  const midnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const thisMonday = midnight - ((at.getUTCDay() + 6) % 7) * DAY;
  return { from: new Date(thisMonday - 7 * DAY).toISOString(), to: new Date(thisMonday).toISOString() };
}

const KEY = `p.key || '-' || i.number AS key`;

function counts(userId: string, from: string, to: string) {
  const completed = all<SummaryIssue>(
    `SELECT ${KEY}, i.title, i.estimate FROM issues i JOIN projects p ON p.id = i.project_id JOIN states s ON s.id = i.state_id
      WHERE s.category = 'completed' AND i.completed_at >= ? AND i.completed_at < ?
        AND i.id IN (SELECT issue_id FROM issue_assignees WHERE user_id = ?)
      ORDER BY i.completed_at, i.number`,
    [from, to, userId],
  );
  // "Worked on" is the person's own work: real edits (status, text, estimate, creating it) on issues they are assigned
  // to or reported, issues they commented on or logged time on, and whatever they finished. Reorganising other
  // people's issues (bulk moves, relabelling, reassigning) is left out, or one cleanup would read as 200 tickets.
  const workedOn = get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT a.issue_id FROM activities a JOIN issues i ON i.id = a.issue_id
        WHERE a.actor_id = $u AND a.field IN ('created','state_id','description','estimate','title') AND a.created_at >= $from AND a.created_at < $to
          AND (i.reporter_id = $u OR i.id IN (SELECT issue_id FROM issue_assignees WHERE user_id = $u))
       UNION SELECT issue_id FROM comments WHERE author_id = $u AND created_at >= $from AND created_at < $to
       UNION SELECT issue_id FROM worklogs WHERE user_id = $u AND created_at >= $from AND created_at < $to
       UNION SELECT i.id FROM issues i JOIN states s ON s.id = i.state_id
        WHERE s.category = 'completed' AND i.completed_at >= $from AND i.completed_at < $to
          AND i.id IN (SELECT issue_id FROM issue_assignees WHERE user_id = $u))`,
    { u: userId, from, to },
  )!.n;
  const comments = get<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE author_id = ? AND created_at >= ? AND created_at < ?', [userId, from, to])!.n;
  return { completed, points: completed.reduce((sum, i) => sum + (i.estimate ?? 0), 0), workedOn, comments };
}

/** Markdown and editor markup reduced to one readable line. */
function snippet(body: string, max = 180): string {
  const text = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

export function collectWeeklySummary(userId: string, window = lastWeek()): WeeklySummary | null {
  const user = get<{ id: string; name: string; email: string }>('SELECT id, name, email FROM users WHERE id = ?', [userId]);
  if (!user) return null;
  const { from, to } = window;
  const cur = counts(userId, from, to);
  const prev = counts(userId, new Date(Date.parse(from) - 7 * DAY).toISOString(), from);

  // Status moves by the user on their own issues, oldest first; per issue keep the first "from" and the last "to".
  const moves = all<SummaryIssue & { issue_id: string; old_name: string | null; new_name: string | null }>(
    `SELECT a.issue_id, ${KEY}, i.title, i.estimate, so.name AS old_name, sn.name AS new_name
       FROM activities a JOIN issues i ON i.id = a.issue_id JOIN projects p ON p.id = i.project_id
       LEFT JOIN states so ON so.id = a.old_value LEFT JOIN states sn ON sn.id = a.new_value
      WHERE a.actor_id = ? AND a.field = 'state_id' AND a.created_at >= ? AND a.created_at < ?
        AND i.id IN (SELECT issue_id FROM issue_assignees WHERE user_id = ?)
      ORDER BY a.created_at, a.rowid`,
    [userId, from, to, userId],
  );
  const byIssue = new Map<string, WeeklySummary['moved'][number]>();
  for (const m of moves) {
    const seen = byIssue.get(m.issue_id);
    if (seen) seen.to = m.new_name ?? seen.to;
    else byIssue.set(m.issue_id, { key: m.key, title: m.title, estimate: m.estimate, from: m.old_name ?? '?', to: m.new_name ?? '?' });
  }
  const moved = [...byIssue.values()].filter((m) => m.from !== m.to);

  const handle = user.email.split('@')[0].toLowerCase();
  const mention = new RegExp(`(^|\\s)@${handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-zA-Z0-9_-]|\\.[a-zA-Z0-9])`, 'i');
  const mentions = all<{ key: string; title: string; by: string | null; body: string }>(
    `SELECT ${KEY}, i.title, u.name AS by, c.body FROM comments c JOIN issues i ON i.id = c.issue_id JOIN projects p ON p.id = i.project_id
       LEFT JOIN users u ON u.id = c.author_id
      WHERE c.created_at >= ? AND c.created_at < ? AND (c.author_id IS NULL OR c.author_id != ?) AND c.body LIKE ?
      ORDER BY c.created_at, c.rowid`,
    [from, to, userId, `%@${handle}%`],
  )
    .filter((c) => mention.test(c.body))
    .map((c) => ({ key: c.key, title: c.title, by: c.by ?? 'Someone', snippet: snippet(c.body) }));

  const created = get<{ n: number }>(`SELECT COUNT(*) AS n FROM activities WHERE actor_id = ? AND field = 'created' AND created_at >= ? AND created_at < ?`, [userId, from, to])!.n;
  const minutes = get<{ m: number | null }>('SELECT SUM(minutes) AS m FROM worklogs WHERE user_id = ? AND created_at >= ? AND created_at < ?', [userId, from, to])!.m ?? 0;
  const open = get<{ count: number; points: number | null }>(
    `SELECT COUNT(*) AS count, SUM(i.estimate) AS points FROM issues i JOIN states s ON s.id = i.state_id
      WHERE i.archived_at IS NULL AND s.category NOT IN ('completed','cancelled') AND i.id IN (SELECT issue_id FROM issue_assignees WHERE user_id = ?)`,
    [userId],
  )!;

  return {
    user,
    from,
    to,
    completed: cur.completed,
    points: cur.points,
    workedOn: cur.workedOn,
    moved,
    comments: cur.comments,
    mentions,
    created,
    minutes,
    previous: { points: prev.points, completed: prev.completed.length, workedOn: prev.workedOn, comments: prev.comments },
    open: { count: open.count, points: open.points ?? 0 },
  };
}

/** A week with nothing in it gets no email. */
export const isEmpty = (s: WeeklySummary) => !s.completed.length && !s.workedOn && !s.mentions.length;

// ---------- Layout ----------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const BRAND = '#464280';
const MUTED = '#71717a';
const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

/**
 * The icons are drawn as SVG (server/assets/email/*.svg, the source) and shipped as PNG next to them, because Gmail
 * and Outlook do not render SVG. They travel inside the message as inline images (`cid:`), since Tasklane's own URL
 * is not reachable for a mail provider's image proxy. `emoji` is what shows when inline images are switched off.
 *
 * confetti.png is not an icon: it is the faint party background behind the whole summary (a 480 px wide strip, 1500 px
 * tall, repeated downwards). Its transparency is in the picture itself, because mail clients cannot fade a background.
 */
const ICONS = {
  trophy: { emoji: '🏆', width: 44, height: 44 },
  done: { emoji: '✅', width: 44, height: 44 },
  rocket: { emoji: '🚀', width: 44, height: 44 },
  chat: { emoji: '💬', width: 44, height: 44 },
  moved: { emoji: '➡️', width: 28, height: 28 },
  mention: { emoji: '📣', width: 28, height: 28 },
} as const;
type IconName = keyof typeof ICONS;

const assetDir = path.join(import.meta.dirname, '..', 'assets', 'email');
/** Inline images need a relay that understands `content_id` on attachments; off, the email falls back to emoji. */
const inlineImages = () => process.env.TASKLANE_EMAIL_INLINE_IMAGES === 'true';

const dateRange = (s: WeeklySummary) => {
  const fmt = (iso: string, withMonth: boolean) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', ...(withMonth ? { month: 'short' } : {}), timeZone: 'UTC' });
  const first = new Date(s.from);
  const last = new Date(Date.parse(s.to) - DAY);
  return `${fmt(first.toISOString(), first.getUTCMonth() !== last.getUTCMonth())} – ${fmt(last.toISOString(), true)} ${last.getUTCFullYear()}`;
};

/** One sentence that fits the week, most notable thing first. */
export function headline(s: WeeklySummary): string {
  const first = s.user.name.split(' ')[0];
  if (s.completed.length && s.points) return `Nice work, ${first}! You finished ${plural(s.completed.length, 'ticket')} worth ${plural(s.points, 'story point')}.`;
  if (s.completed.length) return `Nice work, ${first}! You finished ${plural(s.completed.length, 'ticket')}.`;
  if (s.workedOn) return `You kept ${plural(s.workedOn, 'ticket')} moving last week, ${first}.`;
  return `Here is what happened around you last week, ${first}.`;
}

/** The line under a tile. A better week is called out in green; a quieter one just states last week's number. */
function delta(now: number, before: number): { text: string; color: string } {
  if (now > before) return { text: `▲ ${num(now - before)} more than the week before`, color: '#15803d' };
  return { text: now === before ? 'same as the week before' : `${num(before)} the week before`, color: MUTED };
}

const LIST_MAX = 8;

export function renderWeeklySummary(s: WeeklySummary): EmailBody {
  const used = new Set<IconName>();
  const inline = inlineImages();
  const icon = (name: IconName, size?: number) => {
    const i = ICONS[name];
    const w = size ?? i.width;
    const h = Math.round((w / i.width) * i.height);
    if (!inline) return `<span style="font-size:${Math.round(Math.min(h, 44) * 0.7)}px;line-height:1">${i.emoji}</span>`;
    used.add(name);
    return `<img src="cid:tasklane-${name}" width="${w}" height="${h}" alt="${i.emoji}" style="display:block;border:0;width:${w}px;height:${h}px;max-width:100%">`;
  };
  const issueLink = (key: string) => `<a href="${esc(`${config.baseUrl}/issue/${key}`)}" style="color:${BRAND};text-decoration:none;font-weight:bold;white-space:nowrap">${esc(key)}</a>`;
  const more = (n: number) => (n > LIST_MAX ? `<p style="margin:8px 0 0;font-size:12px;line-height:1.5;color:${MUTED}">… and ${n - LIST_MAX} more.</p>` : '');

  const tile = (name: IconName, value: string, label: string, d: { text: string; color: string }, bg: string) =>
    `<td width="50%" valign="top" style="padding:6px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${bg};border-radius:10px"><tr>
<td width="44" valign="middle" style="padding:14px 0 14px 14px">${icon(name)}</td>
<td valign="middle" style="padding:14px 14px 14px 12px">
<div style="font-size:26px;line-height:1.1;font-weight:bold;color:#18181b">${esc(value)}</div>
<div style="font-size:13px;line-height:1.4;color:#3f3f46">${esc(label)}</div>
<div style="font-size:11px;line-height:1.4;color:${d.color}">${esc(d.text)}</div>
</td></tr></table></td>`;

  const tiles = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:18px -6px 0;width:calc(100% + 12px)">
<tr>${tile('trophy', num(s.points), s.points === 1 ? 'story point achieved' : 'story points achieved', delta(s.points, s.previous.points), '#FFF8E1')}
${tile('done', String(s.completed.length), s.completed.length === 1 ? 'ticket finished' : 'tickets finished', delta(s.completed.length, s.previous.completed), '#E9FAF3')}</tr>
<tr>${tile('rocket', String(s.workedOn), s.workedOn === 1 ? 'ticket worked on' : 'tickets worked on', delta(s.workedOn, s.previous.workedOn), '#EAF2FF')}
${tile('chat', String(s.comments), s.comments === 1 ? 'comment written' : 'comments written', delta(s.comments, s.previous.comments), '#F3EEFF')}</tr>
</table>`;

  const section = (title: string, iconHtml: string, body: string) =>
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:28px 0 10px"><tr>
${iconHtml ? `<td valign="middle" style="padding-right:10px">${iconHtml}</td>` : ''}<td valign="middle" style="font-size:15px;line-height:1.3;font-weight:bold;color:#18181b">${esc(title)}</td></tr></table>${body}`;
  const rowStyle = 'padding:8px 0;border-top:1px solid #f0f0f2;font-size:14px;line-height:1.5;color:#27272a';
  const pill = (text: string, bg: string, color: string) =>
    `<span style="display:inline-block;padding:1px 8px;border-radius:10px;background:${bg};color:${color};font-size:12px;font-weight:bold;white-space:nowrap">${esc(text)}</span>`;

  const completed = s.completed.length
    ? section(
        'Finished',
        icon('done', 28),
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${s.completed
          .slice(0, LIST_MAX)
          .map(
            (i) =>
              `<tr><td valign="top" style="${rowStyle}">${issueLink(i.key)}&nbsp; ${esc(i.title)}</td><td valign="top" align="right" style="${rowStyle};padding-left:12px">${i.estimate ? pill(`${num(i.estimate)} SP`, '#FFF1C2', '#8A5A00') : ''}</td></tr>`,
          )
          .join('')}</table>${more(s.completed.length)}`,
      )
    : '';

  // Issues the user finished are already listed above; here only the ones that are still under way.
  const done = new Set(s.completed.map((i) => i.key));
  const inFlight = s.moved.filter((m) => !done.has(m.key));
  const moved = inFlight.length
    ? section(
        'Moved forward',
        icon('moved'),
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${inFlight
          .slice(0, LIST_MAX)
          .map(
            (m) =>
              `<tr><td valign="top" style="${rowStyle}">${issueLink(m.key)}&nbsp; ${esc(m.title)}<br><span style="font-size:13px;color:${MUTED}">${esc(m.from)} &rarr; </span><strong style="font-size:13px;color:#18181b">${esc(m.to)}</strong></td></tr>`,
          )
          .join('')}</table>${more(inFlight.length)}`,
      )
    : '';

  const mentions = s.mentions.length
    ? section(
        'You were mentioned',
        icon('mention'),
        s.mentions
          .slice(0, LIST_MAX)
          .map(
            (m) =>
              `<p style="margin:10px 0 4px;font-size:13px;line-height:1.5;color:#3f3f46"><strong style="color:#18181b">${esc(m.by)}</strong> on ${issueLink(m.key)} <span style="color:${MUTED}">${esc(m.title)}</span></p>` +
              `<p style="margin:0;padding:10px 14px;border-left:3px solid #FFB3B3;background:#FFF5F5;font-size:13px;line-height:1.55;color:#27272a">${esc(m.snippet)}</p>`,
          )
          .join('') + more(s.mentions.length),
      )
    : '';

  const extras = [
    s.created ? `${plural(s.created, 'ticket')} created` : '',
    s.moved.length ? `${plural(s.moved.length, 'ticket')} moved to a new status` : '',
    s.minutes ? `${num(Math.round((s.minutes / 60) * 10) / 10)} h logged` : '',
  ].filter(Boolean);
  const alsoLine = extras.length ? `<p style="margin:14px 0 0;font-size:13px;line-height:1.5;color:${MUTED}">Also: ${esc(extras.join(' · '))}.</p>` : '';
  const openLine = s.open.count
    ? `<p style="margin:28px 0 0;padding:14px 16px;border-radius:10px;background:#f4f4f5;font-size:14px;line-height:1.5;color:#27272a"><strong>On your plate this week:</strong> ${esc(plural(s.open.count, 'open ticket'))}${s.open.points ? ` (${esc(plural(s.open.points, 'story point'))})` : ''}.</p>`
    : '';

  const settings = `${config.baseUrl}/settings/notifications`;
  const button = `<a href="${esc(config.baseUrl)}" style="display:inline-block;background:${BRAND};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:10px 18px;border-radius:6px">Open Tasklane</a>`;
  const inner = `<p style="margin:0 0 4px;font-size:20px;line-height:1.3;font-weight:bold;color:#18181b">Your week in Tasklane</p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:${MUTED}">${esc(dateRange(s))}</p>
${inline ? '' : `<div style="padding:18px 0;border-radius:12px;background:#F1EFFF;font-size:40px;line-height:1;text-align:center">🎉</div>`}
<p style="margin:${inline ? 28 : 18}px 0 0;font-size:16px;line-height:1.5;color:#27272a">${esc(headline(s))}</p>
${tiles}${alsoLine}${completed}${moved}${mentions}${openLine}
<p style="margin:28px 0 0">${button}</p>`;
  // The party background spans everything above. Both the attribute and the style are set: clients differ in which one they honour.
  const BG = 'tasklane-confetti';
  const main = inline
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" background="cid:${BG}" style="background-image:url(cid:${BG});background-repeat:repeat-y;background-position:top center;background-size:100% auto"><tr><td>${inner}</td></tr></table>`
    : inner;
  const footer = (linkColor: string) =>
    `You get this every Monday because of your Tasklane email settings. <a href="${esc(settings)}" style="color:${linkColor};text-decoration:underline">Change which emails you receive</a>.`;

  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e4e7;border-radius:10px">
<tr><td style="padding:28px 32px 0;font-size:13px;color:${MUTED};font-weight:600;letter-spacing:.02em">TASKLANE</td></tr>
<tr><td style="padding:12px 32px 0">${main}</td></tr>
<tr><td style="padding:28px 32px 28px;font-size:12px;line-height:1.5;color:#a1a1aa">${footer(MUTED)}</td></tr>
</table></td></tr></table></body></html>`;
  const content = `<p style="margin:0 0 12px;font-size:20px;line-height:1.2;font-weight:bold;letter-spacing:.04em;color:${BRAND}">TASKLANE</p>
${main}
<p style="margin:36px 0 0;padding-top:16px;border-top:1px solid #e4e4e7;font-size:12px;line-height:1.5;color:${MUTED}">${footer(BRAND)}</p>`;

  const text = [
    `Your week in Tasklane (${dateRange(s)})`,
    '',
    headline(s),
    '',
    `Story points achieved: ${num(s.points)}`,
    `Tickets finished: ${s.completed.length}`,
    `Tickets worked on: ${s.workedOn}`,
    `Comments written: ${s.comments}`,
    ...(extras.length ? [`Also: ${extras.join(' · ')}`] : []),
    ...(s.completed.length ? ['', 'Finished:', ...s.completed.slice(0, LIST_MAX).map((i) => `- ${i.key} ${i.title}${i.estimate ? ` (${num(i.estimate)} SP)` : ''}`)] : []),
    ...(inFlight.length ? ['', 'Moved forward:', ...inFlight.slice(0, LIST_MAX).map((m) => `- ${m.key} ${m.title}: ${m.from} → ${m.to}`)] : []),
    ...(s.mentions.length ? ['', 'You were mentioned:', ...s.mentions.slice(0, LIST_MAX).map((m) => `- ${m.by} on ${m.key}: ${m.snippet}`)] : []),
    ...(s.open.count ? ['', `On your plate this week: ${plural(s.open.count, 'open ticket')}${s.open.points ? ` (${plural(s.open.points, 'story point')})` : ''}.`] : []),
    '',
    config.baseUrl,
    '',
    '—',
    `Change which emails you receive: ${settings}`,
    '',
  ].join('\n');

  const images = [...used, ...(inline ? (['confetti'] as const) : [])].map((name) => ({
    cid: `tasklane-${name}`,
    filename: `${name}.png`,
    contentType: 'image/png',
    content: fs.readFileSync(path.join(assetDir, `${name}.png`)).toString('base64'),
  }));
  return { html, content, text, images };
}

// ---------- Sending ----------

export const weeklySubject = (s: WeeklySummary) =>
  s.completed.length
    ? `[Tasklane] Your week: ${plural(s.completed.length, 'ticket')} finished${s.points ? `, ${plural(s.points, 'story point')}` : ''} 🎉`
    : `[Tasklane] Your week: ${plural(s.workedOn, 'ticket')} worked on`;

/** Email one user their summary, whatever their preferences say: used by the scheduler after its own checks and by "send me a sample". */
export async function sendWeeklySummary(userId: string, window = lastWeek()): Promise<'sent' | 'empty'> {
  const s = collectWeeklySummary(userId, window);
  if (!s || isEmpty(s)) return 'empty';
  await sendEmail(s.user.email, weeklySubject(s), renderWeeklySummary(s));
  return 'sent';
}

/** Everyone who is active, allowlisted and has the weekly summary switched on. */
export async function sendWeeklySummaries(window = lastWeek()): Promise<{ sent: number; empty: number; failed: number }> {
  const out = { sent: 0, empty: 0, failed: 0 };
  for (const u of all<{ id: string; email: string; email_prefs: string | null }>('SELECT id, email, email_prefs FROM users WHERE active = 1 AND is_bot = 0')) {
    const prefs = parsePrefs(u.email_prefs);
    if (!emailAllowed(u.email) || !prefs.enabled || !prefs.kinds.weekly) continue;
    try {
      out[await sendWeeklySummary(u.id, window)]++;
    } catch (err: any) {
      out.failed++;
      console.warn('[weekly-summary]', u.email, err.message);
    }
  }
  return out;
}

/**
 * Sends on Monday from TASKLANE_WEEKLY_SUMMARY_HOUR (UTC, default 7) on, once per week: the week already sent is
 * remembered in settings, so a restart on Monday does not send twice and a server that was down at 07:00 catches up
 * later the same day. TASKLANE_WEEKLY_SUMMARY=off switches it off.
 */
export function startWeeklySummary() {
  if (process.env.TASKLANE_WEEKLY_SUMMARY === 'off') return;
  const hour = Number(process.env.TASKLANE_WEEKLY_SUMMARY_HOUR ?? 7);
  const tick = () => {
    const at = new Date();
    if (!mailer.configured() || at.getUTCDay() !== 1 || at.getUTCHours() < hour) return;
    const window = lastWeek(at);
    if (getSetting('weekly_summary_sent') === window.from) return;
    setSetting('weekly_summary_sent', window.from);
    sendWeeklySummaries(window).then(
      (r) => console.log('[weekly-summary]', window.from.slice(0, 10), r),
      (err) => console.warn('[weekly-summary]', err.message),
    );
  };
  tick();
  setInterval(tick, 10 * 60_000).unref();
}
