import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, GitBranch, ListChecks, Play, ScrollText, Sparkles, Square, Wand2, Wrench, Hash } from 'lucide-react';
import { api, type ClaudeRun, type IssueDetail, type ProjectDetail, type RunStatus } from '../api';
import { Button, Markdown, Modal, Spinner, Textarea, cx, estimateLabel, timeAgo, toast, toastError } from '../ui';

export const CLAUDE = '#d97757';

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const cls = {
    queued: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
    running: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
    succeeded: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
    failed: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
    cancelled: 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400',
  }[status];
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium capitalize', cls)}>
      {status === 'running' && <span className="size-1.5 animate-pulse rounded-full bg-amber-500" />}
      {status}
    </span>
  );
}

function duration(r: Pick<ClaudeRun, 'started_at' | 'finished_at'>) {
  if (!r.started_at) return '';
  const ms = (r.finished_at ? new Date(r.finished_at) : new Date()).getTime() - new Date(r.started_at).getTime();
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Live log console for one run. */
export function RunConsole({ runId }: { runId: string }) {
  const qc = useQueryClient();
  const { data: run } = useQuery({
    queryKey: ['run', runId],
    queryFn: () => api<ClaudeRun>(`/api/claude/runs/${runId}`),
    refetchInterval: (q) => (q.state.data && ['queued', 'running'].includes(q.state.data.status) ? 3000 : false),
  });
  const box = useRef<HTMLDivElement>(null);
  const events = run?.events ?? [];
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [events.length]);
  if (!run) return <div className="p-3"><Spinner /></div>;
  const live = ['queued', 'running'].includes(run.status);
  return (
    <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-3 py-2 text-xs dark:border-zinc-800">
        <RunStatusBadge status={run.status} />
        <span className="font-medium capitalize">{run.mode}</span>
        {run.branch && (
          <span className="inline-flex items-center gap-1 font-mono text-zinc-500">
            <GitBranch className="size-3" />
            {run.branch}
          </span>
        )}
        <span className="text-zinc-500">{duration(run)}</span>
        {run.cost_usd != null && <span className="text-zinc-500">${run.cost_usd.toFixed(2)}</span>}
        {run.num_turns != null && <span className="text-zinc-500">{run.num_turns} turns</span>}
        <span className="ml-auto flex gap-1.5">
          {run.pr_url && (
            <a href={run.pr_url} target="_blank" rel="noreferrer">
              <Button size="sm" variant="primary">
                <ExternalLink className="size-3" /> Pull request
              </Button>
            </a>
          )}
          {live && (
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                try {
                  await api(`/api/claude/runs/${run.id}/cancel`, { method: 'POST', body: {} });
                  qc.invalidateQueries({ queryKey: ['run', run.id] });
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              <Square className="size-3" /> Cancel
            </Button>
          )}
        </span>
      </div>
      <div ref={box} className="max-h-80 space-y-1 overflow-y-auto bg-zinc-50 p-2 text-[12.5px] scrollbar-thin dark:bg-zinc-900/60">
        {events.map((e) =>
          e.kind === 'tool' ? (
            <div key={e.id} className="flex items-start gap-1.5 font-mono text-[11.5px] text-zinc-500">
              <Wrench className="mt-0.5 size-3 shrink-0" />
              <span className="break-all">{e.text}</span>
            </div>
          ) : e.kind === 'text' ? (
            <div key={e.id} className="rounded bg-white px-2 py-1 dark:bg-zinc-950">
              <Markdown text={e.text} />
            </div>
          ) : (
            <div key={e.id} className={cx('font-mono text-[11.5px]', e.kind === 'error' ? 'whitespace-pre-wrap text-red-600' : 'text-zinc-400')}>
              {e.kind === 'error' ? '✗ ' : '› '}
              {e.text}
            </div>
          ),
        )}
        {live && (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <Spinner className="size-3" /> {run.status === 'queued' ? 'Waiting for a free runner…' : 'Claude is working…'}
          </div>
        )}
        {!events.length && !live && <div className="text-xs text-zinc-500">No log output.</div>}
        {run.error && run.status === 'failed' && <div className="text-xs text-red-600">{run.error}</div>}
      </div>
    </div>
  );
}

type Proposal = { title: string; description: string; estimate: number | null; selected: boolean };

/** AI assist + Claude execution for one issue. */
export function ClaudePanel({ issue, project, onChanged }: { issue: IssueDetail; project: ProjectDetail; onChanged: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [instructions, setInstructions] = useState('');
  const [showInstr, setShowInstr] = useState(false);
  const [assign, setAssign] = useState(false);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [refined, setRefined] = useState<{ title: string; description: string } | null>(null);
  const [breakdown, setBreakdown] = useState<Proposal[] | null>(null);
  const [estimate, setEstimate] = useState<{ estimate: number; confidence: string; reasoning: string } | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  const { data: runs = [] } = useQuery({
    queryKey: ['runs', issue.id],
    queryFn: () => api<ClaudeRun[]>(`/api/issues/${issue.key}/claude/runs`),
    refetchInterval: (q) => (q.state.data?.some((r) => ['queued', 'running'].includes(r.status)) ? 3000 : false),
  });
  const activeRun = selectedRun ?? runs[0]?.id ?? null;
  const running = runs.some((r) => ['queued', 'running'].includes(r.status));
  const noRepo = !project.repo_url && !project.repo_path;

  const assist = async <T,>(name: string, path: string, body: any = {}): Promise<T | null> => {
    setBusy(name);
    try {
      return await api<T>(`/api/issues/${issue.key}/ai/${path}`, { body });
    } catch (e) {
      toastError(e);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const start = async (mode: 'implement' | 'plan') => {
    setBusy(mode);
    try {
      const { runId } = await api<{ runId: string }>(`/api/issues/${issue.key}/claude/runs`, { body: { mode, instructions, assignToClaude: assign } });
      setSelectedRun(runId);
      setInstructions('');
      setShowInstr(false);
      qc.invalidateQueries({ queryKey: ['runs', issue.id] });
      onChanged();
      toast(mode === 'plan' ? 'Claude is planning…' : 'Claude started working on it');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  const apply = async (patch: Record<string, any>) => {
    try {
      await api(`/api/issues/${issue.key}`, { method: 'PATCH', body: patch });
      onChanged();
    } catch (e) {
      toastError(e);
    }
  };

  const AssistBtn = ({ name, icon, children, onClick }: { name: string; icon: React.ReactNode; children: React.ReactNode; onClick: () => void }) => (
    <button
      disabled={!!busy || (!issue.can_edit && name !== 'summarize')}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs hover:border-[#d97757]/60 hover:bg-[#d97757]/5 disabled:opacity-50 dark:border-zinc-700"
    >
      {busy === name ? <Spinner className="size-3" /> : icon}
      {children}
    </button>
  );

  return (
    <section className="rounded-xl border border-[#d97757]/30 bg-[#d97757]/[0.03] p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-lg leading-none" style={{ color: CLAUDE }}>✳</span>
        <span className="font-semibold" style={{ color: CLAUDE }}>Claude</span>
        {running && <RunStatusBadge status="running" />}
      </div>

      <div className="flex flex-wrap gap-1.5">
        <AssistBtn name="refine" icon={<Wand2 className="size-3.5" />} onClick={async () => setRefined(await assist('refine', 'refine'))}>Refine description</AssistBtn>
        <AssistBtn
          name="breakdown"
          icon={<ListChecks className="size-3.5" />}
          onClick={async () => {
            const r = await assist<{ sub_issues: Omit<Proposal, 'selected'>[] }>('breakdown', 'breakdown');
            if (r) setBreakdown(r.sub_issues.map((s) => ({ ...s, selected: true })));
          }}
        >
          Break down
        </AssistBtn>
        <AssistBtn name="estimate" icon={<Hash className="size-3.5" />} onClick={async () => setEstimate(await assist('estimate', 'estimate'))}>Estimate</AssistBtn>
        <AssistBtn
          name="summarize"
          icon={<ScrollText className="size-3.5" />}
          onClick={async () => {
            const r = await assist<{ summary: string }>('summarize', 'summarize');
            if (r) setSummary(r.summary);
          }}
        >
          Summarize thread
        </AssistBtn>
      </div>

      <div className="mt-3 border-t border-[#d97757]/20 pt-3">
        {noRepo ? (
          <div className="text-xs text-zinc-500">
            To let Claude implement issues, connect a repository in{' '}
            <Link to={`/p/${project.key}/settings/claude`} className="text-brand-600 underline">
              project settings → Claude
            </Link>
            .
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                disabled={!!busy || running || !issue.can_edit}
                onClick={() => start('implement')}
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-white disabled:opacity-50"
                style={{ background: CLAUDE }}
              >
                {busy === 'implement' ? <Spinner className="size-3" /> : <Play className="size-3.5" />} Implement &amp; open PR
              </button>
              <Button disabled={!!busy || running || !issue.can_edit} onClick={() => start('plan')}>
                {busy === 'plan' ? <Spinner className="size-3" /> : <Sparkles className="size-3.5" />} Plan only
              </Button>
              <button onClick={() => setShowInstr((s) => !s)} className="text-xs text-zinc-500 underline-offset-2 hover:underline">
                {showInstr ? 'Hide instructions' : '+ Instructions'}
              </button>
            </div>
            {showInstr && <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Extra instructions for this run (e.g. “only touch the bidder service”, “address review comments”)" className="min-h-16 font-sans" />}
            <label className="flex items-center gap-1.5 text-xs text-zinc-500">
              <input type="checkbox" checked={assign} onChange={(e) => setAssign(e.target.checked)} /> Assign the issue to Claude
            </label>
          </div>
        )}
      </div>

      {runs.length > 0 && (
        <div className="mt-3 space-y-2">
          {runs.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {runs.slice(0, 8).map((r) => (
                <button key={r.id} onClick={() => setSelectedRun(r.id)} className={cx('rounded border px-1.5 py-0.5 text-[11px]', r.id === activeRun ? 'border-[#d97757] text-[#d97757]' : 'border-zinc-200 text-zinc-500 dark:border-zinc-700')}>
                  {r.mode} · {r.status} · {timeAgo(r.created_at)}
                </button>
              ))}
            </div>
          )}
          {activeRun && <RunConsole runId={activeRun} />}
        </div>
      )}

      {/* Refine preview */}
      <Modal open={!!refined} onClose={() => setRefined(null)} width={860} title="Refined by Claude">
        {refined && (
          <div className="space-y-3 p-4">
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <div className="mb-1 text-xs font-medium text-zinc-500">Current</div>
                <div className="max-h-[50vh] overflow-y-auto rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
                  <div className="mb-2 font-medium">{issue.title}</div>
                  {issue.description ? <Markdown text={issue.description} /> : <span className="text-zinc-400">No description</span>}
                </div>
              </div>
              <div>
                <div className="mb-1 text-xs font-medium" style={{ color: CLAUDE }}>Proposed</div>
                <div className="max-h-[50vh] overflow-y-auto rounded-md border border-[#d97757]/40 bg-[#d97757]/[0.03] p-3">
                  <div className="mb-2 font-medium">{refined.title}</div>
                  <Markdown text={refined.description} />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRefined(null)}>Discard</Button>
              <Button variant="secondary" onClick={() => { apply({ description: refined.description }); setRefined(null); }}>Accept description only</Button>
              <Button variant="primary" onClick={() => { apply({ title: refined.title, description: refined.description }); setRefined(null); }}>Accept</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Breakdown */}
      <Modal open={!!breakdown} onClose={() => setBreakdown(null)} width={720} title="Proposed sub-issues">
        {breakdown && (
          <div className="space-y-2 p-4">
            {breakdown.map((s, i) => (
              <div key={i} className="flex items-start gap-2 rounded-md border border-zinc-200 p-2 dark:border-zinc-800">
                <input type="checkbox" className="mt-1.5" checked={s.selected} onChange={(e) => setBreakdown(breakdown.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)))} />
                <div className="min-w-0 flex-1 space-y-1">
                  <input value={s.title} onChange={(e) => setBreakdown(breakdown.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} className="w-full bg-transparent text-sm font-medium outline-none" />
                  {s.description && <div className="line-clamp-3 text-xs text-zinc-500">{s.description}</div>}
                </div>
                {s.estimate != null && <span className="rounded bg-zinc-100 px-1.5 text-xs dark:bg-zinc-800">{estimateLabel(project.estimate_scale, s.estimate)}</span>}
              </div>
            ))}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => setBreakdown(null)}>Discard</Button>
              <Button
                variant="primary"
                disabled={!breakdown.some((s) => s.selected) || busy === 'create-subs'}
                onClick={async () => {
                  const create = breakdown.filter((s) => s.selected && s.title.trim()).map(({ title, description, estimate }) => ({ title, description, estimate }));
                  const r = await assist<unknown[]>('create-subs', 'breakdown', { create });
                  if (r) {
                    toast(`Created ${r.length} sub-issues`);
                    setBreakdown(null);
                    onChanged();
                  }
                }}
              >
                {busy === 'create-subs' && <Spinner className="size-3" />} Create {breakdown.filter((s) => s.selected).length} sub-issues
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Estimate */}
      <Modal open={!!estimate} onClose={() => setEstimate(null)} width={480} title="Claude's estimate">
        {estimate && (
          <div className="space-y-3 p-4">
            <div className="flex items-baseline gap-3">
              <span className="text-3xl font-semibold">{estimateLabel(project.estimate_scale, estimate.estimate)}</span>
              <span className="text-sm text-zinc-500">{estimate.confidence} confidence</span>
            </div>
            <Markdown text={estimate.reasoning} className="text-zinc-600 dark:text-zinc-300" />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setEstimate(null)}>Close</Button>
              <Button variant="primary" onClick={() => { apply({ estimate: estimate.estimate }); setEstimate(null); }}>Apply estimate</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Summary */}
      <Modal open={summary != null} onClose={() => setSummary(null)} width={640} title="Thread summary">
        {summary != null && (
          <div className="space-y-3 p-4">
            <Markdown text={summary} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setSummary(null)}>Close</Button>
              <Button
                variant="primary"
                onClick={async () => {
                  try {
                    await api(`/api/issues/${issue.key}/comments`, { body: { body: `**Summary (by Claude)**\n\n${summary}` } });
                    setSummary(null);
                    onChanged();
                  } catch (e) {
                    toastError(e);
                  }
                }}
              >
                Post as comment
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
