import crypto from 'node:crypto';
import { all, get, run, now } from '../db.ts';
import { bus, type AppEvent } from '../events.ts';
import { hydrate, type IssueRow } from './issues.ts';

/** Deliver events to configured outgoing webhooks, signed with HMAC-SHA256 (`X-Tasklane-Signature`). */
export function startWebhooks() {
  bus.subscribe((e) => {
    if (e.type === 'notification' || e.type === 'claude.event') return;
    deliver(e).catch((err) => console.warn('[webhook]', err.message));
  });
}

async function deliver(e: Exclude<AppEvent, { type: 'notification' }>) {
  const hooks = all<{ id: string; url: string; secret: string; events: string; project_id: string | null }>('SELECT * FROM webhooks WHERE active = 1');
  const targets = hooks.filter((h) => {
    const events: string[] = JSON.parse(h.events);
    return (!h.project_id || h.project_id === e.projectId) && (events.includes('*') || events.includes(e.type));
  });
  if (!targets.length) return;
  const issueId = 'issueId' in e ? e.issueId : null;
  const issue = issueId ? get<IssueRow>('SELECT * FROM issues WHERE id = ?', [issueId]) : null;
  const payload = JSON.stringify({ event: e.type, sent_at: now(), data: e, issue: issue ? hydrate([issue])[0] : null });
  await Promise.all(
    targets.map(async (h) => {
      const sig = crypto.createHmac('sha256', h.secret).update(payload).digest('hex');
      try {
        const res = await fetch(h.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tasklane-event': e.type, 'x-tasklane-signature': `sha256=${sig}` }, body: payload, signal: AbortSignal.timeout(10_000) });
        run('UPDATE webhooks SET last_status = ?, last_error = NULL WHERE id = ?', [res.status, h.id]);
      } catch (err: any) {
        run('UPDATE webhooks SET last_status = NULL, last_error = ? WHERE id = ?', [String(err.message).slice(0, 300), h.id]);
      }
    }),
  );
}

/** Periodic housekeeping: wake snoozed intake items and auto-archive old completed issues. */
export function startHousekeeping() {
  const tick = () => {
    run(`UPDATE issues SET intake_status = 'pending', snoozed_until = NULL WHERE intake_status = 'snoozed' AND snoozed_until <= ?`, [now()]);
    for (const p of all<{ id: string; auto_archive_months: number }>('SELECT id, auto_archive_months FROM projects WHERE auto_archive_months > 0')) {
      const cutoff = new Date(Date.now() - p.auto_archive_months * 30 * 86400_000).toISOString();
      run(
        `UPDATE issues SET archived_at = ? WHERE project_id = ? AND archived_at IS NULL AND completed_at < ?
           AND state_id IN (SELECT id FROM states WHERE category IN ('completed','cancelled'))`,
        [now(), p.id, cutoff],
      );
    }
  };
  tick();
  setInterval(tick, 60 * 60_000).unref();
}
