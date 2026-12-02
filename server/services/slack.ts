import crypto from 'node:crypto';
import { all, get, getSetting, run } from '../db.ts';
import { bus, type AppEvent } from '../events.ts';
import { config } from '../config.ts';
import { getProject, hydrate, type IssueRow } from './issues.ts';

export const slackBotToken = () => process.env.SLACK_BOT_TOKEN || getSetting('slack_bot_token');
export const slackSigningSecret = () => process.env.SLACK_SIGNING_SECRET || getSetting('slack_signing_secret');

/** Verify Slack's v0 request signature (https://api.slack.com/authentication/verifying-requests-from-slack). */
export function verifySlackSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined): boolean {
  const secret = slackSigningSecret();
  if (!secret || !timestamp || !signature) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 60 * 5) return false;
  const expected = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function slackApi(method: string, body: Record<string, any>): Promise<any> {
  const token = slackBotToken();
  if (!token) throw new Error('Slack bot token is not configured');
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  if (!json.ok) throw new Error(`Slack ${method}: ${json.error}`);
  return json;
}

/** Map a Slack user to a Tasklane user: explicit slack_user_id first, then by email via users.info. */
export async function resolveSlackUser(slackUserId: string) {
  const byId = get<any>('SELECT * FROM users WHERE slack_user_id = ? AND active = 1', [slackUserId]);
  if (byId) return byId;
  try {
    const info = await slackApi('users.info', { user: slackUserId });
    const email = info.user?.profile?.email;
    if (!email) return null;
    const u = get<any>('SELECT * FROM users WHERE email = ? AND active = 1', [email]);
    if (u) run('UPDATE users SET slack_user_id = ? WHERE id = ?', [slackUserId, u.id]);
    return u ?? null;
  } catch {
    return null;
  }
}

const PRIORITY_EMOJI: Record<string, string> = { urgent: ':rotating_light:', high: ':arrow_up:', medium: ':small_orange_diamond:', low: ':arrow_down:', none: '' };

export function issueUrl(key: string) {
  return `${config.baseUrl}/issue/${key}`;
}

/** Block Kit card for an issue; used by notifications, slash commands and unfurls. */
export function issueBlocks(issue: IssueRow, headline?: string) {
  const [dto] = hydrate([issue]);
  const assignees = dto.assignee_ids.length
    ? all<{ name: string; slack_user_id: string | null }>(`SELECT name, slack_user_id FROM users WHERE id IN (${dto.assignee_ids.map(() => '?').join(',')})`, dto.assignee_ids)
        .map((u) => (u.slack_user_id ? `<@${u.slack_user_id}>` : u.name))
        .join(', ')
    : '_Unassigned_';
  const labels = dto.label_ids.length
    ? all<{ name: string }>(`SELECT name FROM labels WHERE id IN (${dto.label_ids.map(() => '?').join(',')})`, dto.label_ids).map((l) => `\`${l.name}\``).join(' ')
    : '';
  const fields = [
    `*Status:* ${dto.state.name}`,
    `*Priority:* ${PRIORITY_EMOJI[dto.priority]} ${dto.priority}`,
    `*Assignee:* ${assignees}`,
    dto.estimate != null ? `*Estimate:* ${dto.estimate}` : null,
    dto.type ? `*Type:* ${dto.type.name}` : null,
    labels ? `*Labels:* ${labels}` : null,
  ].filter(Boolean) as string[];
  return {
    text: `${headline ? headline + ' — ' : ''}${dto.key}: ${dto.title}`,
    blocks: [
      ...(headline ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: headline }] }] : []),
      { type: 'section', text: { type: 'mrkdwn', text: `*<${issueUrl(dto.key)}|${dto.key}: ${escapeSlack(dto.title)}>*` } },
      { type: 'section', fields: fields.map((f) => ({ type: 'mrkdwn', text: f })) },
    ],
  };
}

export const escapeSlack = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function postToProject(projectId: string, event: string, message: { text: string; blocks?: any[] }) {
  const p = getProject(projectId);
  if (!p) return;
  const events: string[] = JSON.parse(p.slack_events);
  if (!events.includes(event)) return;
  if (p.slack_webhook_url) {
    await fetch(p.slack_webhook_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
  } else if (p.slack_channel_id && slackBotToken()) {
    await slackApi('chat.postMessage', { channel: p.slack_channel_id, ...message, unfurl_links: false });
  }
}

async function dm(userId: string, message: { text: string; blocks?: any[] }) {
  if (!slackBotToken()) return;
  const u = get<{ slack_user_id: string | null }>('SELECT slack_user_id FROM users WHERE id = ?', [userId]);
  if (!u?.slack_user_id) return;
  await slackApi('chat.postMessage', { channel: u.slack_user_id, ...message, unfurl_links: false });
}

const actorName = (actorId: string | null) => (actorId ? (get<{ name: string }>('SELECT name FROM users WHERE id = ?', [actorId])?.name ?? 'Someone') : 'Someone');

async function handle(e: AppEvent) {
  if (e.type === 'issue.created') {
    const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [e.issueId]);
    if (!issue) return;
    const msg = issueBlocks(issue, issue.intake_status === 'pending' ? `:inbox_tray: New intake request from ${actorName(e.actorId)}` : `:new: ${actorName(e.actorId)} created`);
    await postToProject(e.projectId, 'issue.created', msg);
  } else if (e.type === 'issue.updated') {
    const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [e.issueId]);
    if (!issue) return;
    const state = e.changes.find((c) => c.field === 'state_id');
    if (state) {
      const name = get<{ name: string }>('SELECT name FROM states WHERE id = ?', [state.new])?.name;
      await postToProject(e.projectId, 'issue.state', issueBlocks(issue, `:arrow_right: ${actorName(e.actorId)} moved to *${name}*`));
    }
    const assignees = e.changes.find((c) => c.field === 'assignees');
    if (assignees) {
      const before = (assignees.old ?? '').split(',').filter(Boolean);
      const added = (assignees.new ?? '').split(',').filter((u) => u && !before.includes(u));
      await postToProject(e.projectId, 'issue.assigned', issueBlocks(issue, `:bust_in_silhouette: ${actorName(e.actorId)} changed assignees`));
      for (const u of added) if (u !== e.actorId) await dm(u, issueBlocks(issue, `:wave: ${actorName(e.actorId)} assigned you`));
    }
  } else if (e.type === 'comment.created') {
    const c = get<{ body: string; created_at: string; updated_at: string }>('SELECT body, created_at, updated_at FROM comments WHERE id = ?', [e.commentId]);
    const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [e.issueId]);
    if (!c || !issue || c.created_at !== c.updated_at) return;
    const msg = issueBlocks(issue, `:speech_balloon: ${actorName(e.actorId)} commented`);
    msg.blocks.push({ type: 'section', text: { type: 'mrkdwn', text: '>' + escapeSlack(c.body.slice(0, 600)).replace(/\n/g, '\n>') } } as any);
    await postToProject(e.projectId, 'comment.created', msg);
  } else if (e.type === 'claude.run' && ['succeeded', 'failed'].includes(e.status)) {
    const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [e.issueId]);
    const r = get<{ pr_url: string | null; summary: string | null; error: string | null; triggered_by: string | null }>('SELECT * FROM claude_runs WHERE id = ?', [e.runId]);
    if (!issue || !r) return;
    const headline = e.status === 'succeeded' ? `:robot_face: Claude finished${r.pr_url ? ` — <${r.pr_url}|pull request>` : ''}` : `:x: Claude run failed: ${escapeSlack((r.error ?? '').slice(0, 200))}`;
    const msg = issueBlocks(issue, headline);
    await postToProject(e.projectId, 'claude.finished', msg);
    if (r.triggered_by) await dm(r.triggered_by, msg);
  }
}

export function startSlackNotifier() {
  bus.subscribe((e) => {
    handle(e).catch((err) => console.warn('[slack]', err.message));
  });
}
