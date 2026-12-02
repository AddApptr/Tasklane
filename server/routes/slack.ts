import type { FastifyInstance } from 'fastify';
import { all, get } from '../db.ts';
import { hasProjectRole, visibleProjectIds, type User } from '../auth.ts';
import { addComment, createIssue, getIssue, getProject, hydrate, listIssues, updateIssue, type IssueRow, type ProjectRow } from '../services/issues.ts';
import { escapeSlack, issueBlocks, issueUrl, resolveSlackUser, slackApi, verifySlackSignature } from '../services/slack.ts';
import { anthropicApiKey, draftIssue } from '../services/ai.ts';
import { enqueueRun } from '../services/runner.ts';
import { config } from '../config.ts';

type Reply = { response_type?: 'ephemeral' | 'in_channel'; text: string; blocks?: any[]; replace_original?: boolean };

const HELP = `*Tasklane commands*
• \`/tasklane create [KEY] <what needs doing>\` — create an issue (Claude drafts title, description, labels & estimate)
• \`/tasklane KEY-12\` — show an issue
• \`/tasklane mine\` — your open issues
• \`/tasklane search <text>\`
• \`/tasklane move KEY-12 <state>\` · \`/tasklane assign KEY-12 me|@user\` · \`/tasklane comment KEY-12 <text>\`
• \`/tasklane run KEY-12 [extra instructions]\` — Claude implements it and opens a PR
• \`/tasklane plan KEY-12\` — Claude posts an implementation plan
Tip: set this channel as a project's Slack channel to drop the KEY.`;

function withActions(issue: IssueRow, msg: { text: string; blocks: any[] }) {
  const key = hydrate([issue])[0].key;
  msg.blocks.push({
    type: 'actions',
    elements: [
      { type: 'button', text: { type: 'plain_text', text: 'Open' }, url: issueUrl(key) },
      { type: 'button', text: { type: 'plain_text', text: 'Assign to me' }, action_id: 'assign_me', value: issue.id },
      { type: 'button', text: { type: 'plain_text', text: 'Run Claude' }, action_id: 'run_claude', value: issue.id, style: 'primary' },
    ],
  });
  return msg;
}

function issueFor(user: User, key: string, min: 'viewer' | 'member' = 'viewer') {
  const issue = getIssue(key.toUpperCase());
  if (!issue) return null;
  const p = getProject(issue.project_id)!;
  return hasProjectRole(user, p, min) ? { issue, project: p } : null;
}

async function respondLater(url: string, body: Reply) {
  await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}

/** Shared by the slash command and @mentions. Returns an immediate reply; long work posts to `later`. */
async function handleCommand(user: User, text: string, channelId: string, later: (r: Reply) => Promise<void>): Promise<Reply> {
  const [cmd = 'help', ...rest] = text.trim().split(/\s+/);
  const arg = rest.join(' ');
  const lc = cmd.toLowerCase();
  const channelProject = get<ProjectRow>('SELECT * FROM projects WHERE slack_channel_id = ? AND archived = 0', [channelId]);

  if (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(cmd)) return showIssue(user, cmd);
  if (lc === 'show') return showIssue(user, rest[0] ?? '');

  if (lc === 'create' || lc === 'new') {
    let project = channelProject ?? null;
    let body = arg;
    const maybeKey = rest[0] && getProject(rest[0]);
    if (maybeKey && rest.length > 1) {
      project = maybeKey;
      body = rest.slice(1).join(' ');
    }
    if (!project) return { response_type: 'ephemeral', text: 'Which project? Use `/tasklane create KEY <text>` or link this channel to a project.' };
    if (!hasProjectRole(user, project, 'viewer')) return { response_type: 'ephemeral', text: `You don't have access to ${project.key}.` };
    if (!body.trim()) return { response_type: 'ephemeral', text: 'Describe the issue after the command.' };
    const p = project;
    const asIntake = !hasProjectRole(user, p, 'member');
    (async () => {
      let input: any = { title: body.slice(0, 200), description: body.length > 200 ? body : '' };
      if (anthropicApiKey()) {
        try {
          const d = await draftIssue(p, body);
          input = {
            title: d.title,
            description: `${d.description}\n\n---\n_Created from Slack by ${user.name}. Original request:_\n> ${body.replace(/\n/g, '\n> ')}`,
            priority: d.priority,
            estimate: d.estimate,
            type_id: d.type ? get<{ id: string }>('SELECT id FROM issue_types WHERE project_id = ? AND name = ? COLLATE NOCASE', [p.id, d.type])?.id : undefined,
            label_ids: d.labels.map((n) => get<{ id: string }>('SELECT id FROM labels WHERE project_id = ? AND name = ? COLLATE NOCASE', [p.id, n])?.id).filter(Boolean),
          };
        } catch (e: any) {
          console.warn('[slack] draft failed', e.message);
        }
      }
      const issue = createIssue(user, p.id, { ...input, ...(asIntake && p.intake_enabled ? { intake_status: 'pending', intake_source: 'slack' } : {}) });
      await later({ response_type: 'in_channel', ...withActions(issue, issueBlocks(issue, `${asIntake ? ':inbox_tray: Intake request' : ':new: Created'} by <@${user.slack_user_id}>`)) });
    })();
    return { response_type: 'ephemeral', text: anthropicApiKey() ? ':hourglass_flowing_sand: Claude is drafting the issue…' : ':hourglass_flowing_sand: Creating…' };
  }

  if (lc === 'mine') {
    const issues = hydrate(listIssues({ projectIds: visibleProjectIds(user), assigneeIds: [user.id], stateCategories: ['unstarted', 'started'], orderBy: 'priority', limit: 20 }));
    if (!issues.length) return { response_type: 'ephemeral', text: 'Nothing assigned to you :tada:' };
    return { response_type: 'ephemeral', text: issues.map((i) => `• <${issueUrl(i.key)}|${i.key}> ${escapeSlack(i.title)} — _${i.state.name}_`).join('\n') };
  }

  if (lc === 'search') {
    const issues = hydrate(listIssues({ projectIds: visibleProjectIds(user), q: arg, orderBy: 'updated', limit: 15 }));
    return { response_type: 'ephemeral', text: issues.length ? issues.map((i) => `• <${issueUrl(i.key)}|${i.key}> ${escapeSlack(i.title)} — _${i.state.name}_`).join('\n') : 'No matches.' };
  }

  if (lc === 'move') {
    const found = issueFor(user, rest[0] ?? '', 'member');
    if (!found) return { response_type: 'ephemeral', text: 'Issue not found.' };
    const wanted = rest.slice(1).join(' ').toLowerCase();
    const states = all<{ id: string; name: string; category: string }>('SELECT id, name, category FROM states WHERE project_id = ? ORDER BY position', [found.project.id]);
    const st = states.find((s) => s.name.toLowerCase() === wanted) ?? states.find((s) => s.name.toLowerCase().startsWith(wanted)) ?? states.find((s) => s.category === wanted);
    if (!st) return { response_type: 'ephemeral', text: `Unknown state. Options: ${states.map((s) => s.name).join(', ')}` };
    const updated = updateIssue(user, found.issue, { state_id: st.id });
    return { response_type: 'in_channel', ...issueBlocks(updated, `:arrow_right: <@${user.slack_user_id}> moved to *${st.name}*`) };
  }

  if (lc === 'assign') {
    const found = issueFor(user, rest[0] ?? '', 'member');
    if (!found) return { response_type: 'ephemeral', text: 'Issue not found.' };
    const who = rest[1] ?? 'me';
    let target: User | null = user;
    const m = /^<@([A-Z0-9]+)(\|[^>]*)?>$/.exec(who);
    if (m) target = await resolveSlackUser(m[1]);
    else if (who !== 'me') target = get<User>('SELECT * FROM users WHERE (email LIKE ? OR name LIKE ?) AND active = 1', [`${who.replace('@', '')}%`, `${who.replace('@', '')}%`]) ?? null;
    if (!target) return { response_type: 'ephemeral', text: `Couldn't find ${who} in Tasklane.` };
    const cur = all<{ user_id: string }>('SELECT user_id FROM issue_assignees WHERE issue_id = ?', [found.issue.id]).map((a) => a.user_id);
    const updated = updateIssue(user, found.issue, { assignee_ids: [...new Set([...cur, target.id])] });
    return { response_type: 'in_channel', ...issueBlocks(updated, `:bust_in_silhouette: Assigned to ${target.name}`) };
  }

  if (lc === 'comment') {
    const found = issueFor(user, rest[0] ?? '');
    if (!found) return { response_type: 'ephemeral', text: 'Issue not found.' };
    addComment(user, found.issue, rest.slice(1).join(' '), 'slack');
    return { response_type: 'ephemeral', text: `:speech_balloon: Comment added to ${rest[0].toUpperCase()}` };
  }

  if (lc === 'run' || lc === 'plan') {
    const found = issueFor(user, rest[0] ?? '', 'member');
    if (!found) return { response_type: 'ephemeral', text: 'Issue not found.' };
    if (!hasProjectRole(user, found.project, found.project.claude_min_role as any)) return { response_type: 'ephemeral', text: `Running Claude in ${found.project.key} requires the ${found.project.claude_min_role} role.` };
    try {
      enqueueRun(user, found.issue, { mode: lc === 'plan' ? 'plan' : 'implement', instructions: rest.slice(1).join(' ') });
    } catch (e: any) {
      return { response_type: 'ephemeral', text: `:warning: ${e.message}` };
    }
    return { response_type: 'in_channel', ...issueBlocks(found.issue, `:robot_face: <@${user.slack_user_id}> asked Claude to ${lc === 'plan' ? 'plan' : 'implement'} this. I'll post here when it's done.`) };
  }

  return { response_type: 'ephemeral', text: HELP };
}

function showIssue(user: User, key: string): Reply {
  const found = issueFor(user, key);
  if (!found) return { response_type: 'ephemeral', text: `Issue ${key} not found.` };
  return { response_type: 'in_channel', ...withActions(found.issue, issueBlocks(found.issue)) };
}

const notLinked = (): Reply => ({
  response_type: 'ephemeral',
  text: `Your Slack account isn't linked to a Tasklane user. Make sure your Slack email matches your Tasklane email, or set your Slack member ID in ${config.baseUrl}/settings/profile.`,
});

export default async function slackRoutes(app: FastifyInstance) {
  // Slack signs the raw body, so this scope keeps it as a string.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => done(null, body));

    scope.addHook('preHandler', async (req, reply) => {
      const ok = verifySlackSignature(req.body as string, req.headers['x-slack-request-timestamp'] as string, req.headers['x-slack-signature'] as string);
      if (!ok) return reply.code(401).send({ error: 'Invalid Slack signature' });
    });

    scope.post('/api/slack/commands', async (req) => {
      const form = new URLSearchParams(req.body as string);
      const user = await resolveSlackUser(form.get('user_id')!);
      if (!user) return notLinked();
      const responseUrl = form.get('response_url')!;
      return handleCommand(user, form.get('text') ?? '', form.get('channel_id') ?? '', (r) => respondLater(responseUrl, r));
    });

    scope.post('/api/slack/interactivity', async (req) => {
      const payload = JSON.parse(new URLSearchParams(req.body as string).get('payload') ?? '{}');
      const user = await resolveSlackUser(payload.user?.id);
      const action = payload.actions?.[0];
      if (!user || !action) return notLinked();
      const issue = get<IssueRow>('SELECT * FROM issues WHERE id = ?', [action.value]);
      const project = issue && getProject(issue.project_id);
      if (!issue || !project || !hasProjectRole(user, project, 'member')) {
        await respondLater(payload.response_url, { response_type: 'ephemeral', replace_original: false, text: 'You cannot change this issue.' });
        return {};
      }
      if (action.action_id === 'assign_me') {
        const cur = all<{ user_id: string }>('SELECT user_id FROM issue_assignees WHERE issue_id = ?', [issue.id]).map((a) => a.user_id);
        const updated = updateIssue(user, issue, { assignee_ids: [...new Set([...cur, user.id])] });
        await respondLater(payload.response_url, { replace_original: true, ...withActions(updated, issueBlocks(updated, `:bust_in_silhouette: ${user.name} took this`)) });
      } else if (action.action_id === 'run_claude') {
        let text = `:robot_face: ${user.name} started Claude on this issue`;
        try {
          if (!hasProjectRole(user, project, project.claude_min_role as any)) throw new Error(`requires the ${project.claude_min_role} role`);
          enqueueRun(user, issue);
        } catch (e: any) {
          text = `:warning: Could not start Claude: ${e.message}`;
        }
        await respondLater(payload.response_url, { response_type: 'in_channel', replace_original: false, text });
      }
      return {};
    });

    scope.post('/api/slack/events', async (req) => {
      const body = JSON.parse(req.body as string);
      if (body.type === 'url_verification') return { challenge: body.challenge };
      const ev = body.event;
      if (ev?.type === 'link_shared') {
        const unfurls: Record<string, any> = {};
        for (const link of ev.links ?? []) {
          const m = /\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/.exec(link.url);
          const issue = m && getIssue(m[1].toUpperCase());
          // Unfurls are visible to the whole channel, so only unfurl issues in public projects.
          if (issue && !getProject(issue.project_id)!.is_private) unfurls[link.url] = { blocks: issueBlocks(issue).blocks };
        }
        if (Object.keys(unfurls).length) slackApi('chat.unfurl', { channel: ev.channel, ts: ev.message_ts, unfurls }).catch((e) => console.warn('[slack] unfurl', e.message));
      } else if (ev?.type === 'app_mention') {
        (async () => {
          const user = await resolveSlackUser(ev.user);
          const post = (r: Reply) => slackApi('chat.postMessage', { channel: ev.channel, thread_ts: ev.thread_ts ?? ev.ts, text: r.text, blocks: r.blocks }).then(() => {});
          if (!user) return post(notLinked());
          const text = String(ev.text).replace(/<@[A-Z0-9]+>/g, '').trim();
          await post(await handleCommand(user, text, ev.channel, post));
        })().catch((e) => console.warn('[slack] mention', e.message));
      }
      return { ok: true };
    });
  });
}
