import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bot, ExternalLink, GitBranch, GitPullRequest, Tag, Terminal } from '../icons';
import { api, useUserMap, type ClaudeRun } from '../api';
import { Avatar, Empty, Spinner, cx, timeAgo } from '../ui';

type Row = ClaudeRun & { issue_key: string; issue_title: string; project_id: string };

export const RUN_STATUS_STYLE: Record<string, string> = {
  queued: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  running: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  succeeded: 'bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300',
  failed: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300',
  cancelled: 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400',
};

export function RunStatusBadge({ status }: { status: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium capitalize', RUN_STATUS_STYLE[status])}>
      {status === 'running' && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      {status}
    </span>
  );
}

function duration(r: Row) {
  if (!r.started_at) return '—';
  const end = r.finished_at ? new Date(r.finished_at).getTime() : Date.now();
  const s = Math.round((end - new Date(r.started_at).getTime()) / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export function ClaudeRunsPage() {
  const { data = [], isLoading } = useQuery({ queryKey: ['claude-runs'], queryFn: () => api<Row[]>('/api/claude/runs'), refetchInterval: 15_000 });
  const users = useUserMap();
  const [params, setParams] = useSearchParams();
  const weekAgo = Date.now() - 7 * 86400_000;
  const week = data.filter((r) => new Date(r.created_at).getTime() >= weekAgo);
  const finished = data.filter((r) => r.status === 'succeeded' || r.status === 'failed');
  const success = finished.length ? Math.round((finished.filter((r) => r.status === 'succeeded').length / finished.length) * 100) : null;
  const cost = data.reduce((a, r) => a + (r.cost_usd ?? 0), 0);
  const prs = data.filter((r) => r.pr_url).length;

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <Bot className="size-4 text-[#d97757]" />
        <span className="font-medium">Claude runs</span>
      </div>
      <div className="flex-1 overflow-auto">
        <div className="w-full max-w-[1600px] space-y-6 px-6 py-6 lg:px-8">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              ['Runs this week', week.length],
              ['Success rate', success == null ? '—' : `${success}%`],
              ['Pull requests opened', prs],
              ['Total cost (est.)', `$${cost.toFixed(2)}`],
            ].map(([l, v]) => (
              <div key={l as string} className="rounded-xl border border-zinc-200 px-4 py-3 dark:border-zinc-800">
                <div className="text-xs text-zinc-500">{l}</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">{v}</div>
              </div>
            ))}
          </div>

          <details className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-sm dark:border-zinc-800 dark:bg-zinc-900/40" open={!data.length}>
            <summary className="cursor-pointer font-medium">How Claude execution works</summary>
            <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-zinc-600 dark:text-zinc-400">
              <li>
                A project admin connects a repository in <b>Project settings → Claude</b> (an HTTPS/SSH remote, or a path mounted into the container) and can add project-specific instructions.
              </li>
              <li>
                Start a run from an issue with <b>Implement &amp; open PR</b> (or <b>Plan</b>), by adding the project's trigger label, or from Slack with <code>/tasklane run KEY-12</code>.
              </li>
              <li>
                Claude works unattended in an isolated git worktree on a branch named <code className="inline-flex items-center gap-1"><GitBranch className="size-3" />tasklane/&lt;key&gt;-…</code>, runs tests and commits.
              </li>
              <li>
                Tasklane pushes the branch and opens a <GitPullRequest className="inline size-3.5" /> GitHub or Bitbucket pull request, comments the summary and PR link on the issue, notifies Slack, and moves the issue to the configured state.
              </li>
              <li>
                Comment on the issue and run again to iterate: follow-up runs continue on the same branch and PR.
              </li>
            </ol>
            <p className="mt-3 flex items-center gap-1.5 text-xs text-zinc-500">
              <Tag className="size-3.5" /> Budget and turn limits are set server-side (TASKLANE_CLAUDE_MAX_BUDGET_USD, TASKLANE_CLAUDE_MAX_TURNS).
            </p>
          </details>

          {isLoading ? (
            <div className="flex justify-center py-12">
              <Spinner />
            </div>
          ) : !data.length ? (
            <Empty icon={<Terminal className="size-10" />} title="No runs yet">
              Open an issue in a project with a connected repository and click “Implement &amp; open PR”.
            </Empty>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
              <table className="w-full text-sm">
                <thead className="bg-zinc-50 text-left text-xs text-zinc-500 dark:bg-zinc-900/60">
                  <tr>
                    {['Status', 'Issue', 'Mode', 'By', 'Branch', 'PR', 'Cost', 'Duration', 'Started'].map((h) => (
                      <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {data.map((r) => (
                    <tr key={r.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                      <td className="px-3 py-2">
                        <RunStatusBadge status={r.status} />
                      </td>
                      <td className="max-w-xs px-3 py-2">
                        <button
                          onClick={() => {
                            params.set('peek', r.issue_key);
                            setParams(params);
                          }}
                          className="block truncate text-left hover:underline"
                          title={r.error ?? undefined}
                        >
                          <span className="text-zinc-500">{r.issue_key}</span> {r.issue_title}
                        </button>
                      </td>
                      <td className="px-3 py-2 capitalize">{r.mode}</td>
                      <td className="px-3 py-2">
                        <span className="flex items-center gap-1.5">
                          <Avatar user={r.triggered_by ? users.get(r.triggered_by) : null} size={18} />
                          <span className="truncate text-xs">{r.triggered_by ? (users.get(r.triggered_by)?.name ?? '') : 'label trigger'}</span>
                        </span>
                      </td>
                      <td className="max-w-[200px] truncate px-3 py-2 font-mono text-xs text-zinc-500">{r.branch ?? '—'}</td>
                      <td className="px-3 py-2">
                        {r.pr_url ? (
                          <a href={r.pr_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-600 hover:underline">
                            Open <ExternalLink className="size-3" />
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2 tabular-nums">{r.cost_usd != null ? `$${r.cost_usd.toFixed(2)}` : '—'}</td>
                      <td className="px-3 py-2 tabular-nums">{duration(r)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-zinc-500">{timeAgo(r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-zinc-500">
            Configure Claude per project under <Link className="text-brand-600" to="/settings/integrations">Settings → Integrations</Link> and each project's settings.
          </p>
        </div>
      </div>
    </div>
  );
}
