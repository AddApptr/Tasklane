// "Development" card on the issue page: Forgejo branches, commits and pull requests that mention the issue key
// (linked automatically by the server), plus Create branch / Link branch when nothing exists yet.
import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink } from 'react-router-dom';
import { ArrowRight, Bot, Check, ChevronDown, ChevronRight, Copy, ExternalLink, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestClosed, Link2, Plus, Sparkles, X } from '../icons';
import { api, useDevelopment, useForgejoRepos, type DevLink, type ForgejoBranch, type IssueDetail, type ProjectDetail } from '../api';
import { Button, Field, Input, Modal, Spinner, cx, inputCls, timeAgo, toast, toastError } from '../ui';

const PR_STYLE: Record<string, { icon: ReactNode; label: string; cls: string }> = {
  open: { icon: <GitPullRequest className="size-4 text-emerald-600" />, label: 'Open', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300' },
  merged: { icon: <GitMerge className="size-4 text-violet-600" />, label: 'Merged', cls: 'bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300' },
  closed: { icon: <GitPullRequestClosed className="size-4 text-red-500" />, label: 'Closed', cls: 'bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300' },
};

function useCollapsed(key: string) {
  const storeKey = `tl-issue-card:${key}`;
  const [closed, setClosed] = useState(() => {
    try {
      return localStorage.getItem(storeKey) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setClosed(!closed);
    try {
      localStorage.setItem(storeKey, closed ? '0' : '1');
    } catch {}
  };
  return [closed, toggle] as const;
}

function CopyButton({ text, title }: { text: string; title: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="shrink-0 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
      title={title}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        } catch {
          toast(text);
        }
      }}
    >
      {done ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
    </button>
  );
}

const shortRepo = (repo: string) => repo.split('/').pop() ?? repo;

export function DevelopmentPanel({ issue, project }: { issue: IssueDetail; project: ProjectDetail }) {
  const { data: dev, isLoading } = useDevelopment(issue.key);
  const qc = useQueryClient();
  const [closed, toggle] = useCollapsed('development');
  const [modal, setModal] = useState<'create' | 'link' | null>(null);
  const [allCommits, setAllCommits] = useState(false);
  if (isLoading || !dev) return null;
  const total = dev.pull_requests.length + dev.branches.length + dev.commits.length;
  if (!dev.configured && !total) return null;
  const canEdit = issue.can_edit && dev.configured;
  const refresh = () => qc.invalidateQueries({ queryKey: ['dev', issue.key] });
  const remove = async (l: DevLink) => {
    try {
      await api(`/api/issues/${issue.key}/development/links/${l.id}`, { method: 'DELETE' });
      refresh();
    } catch (e) {
      toastError(e);
    }
  };
  const reviewAgain = async (l: DevLink) => {
    try {
      await api(`/api/issues/${issue.key}/development/links/${l.id}/review`, { body: {} });
      toast(`Claude is reviewing #${l.ref}; the review appears on the PR and here`);
    } catch (e) {
      toastError(e);
    }
  };
  const open = dev.pull_requests.filter((p) => p.state === 'open').length;
  const summary = total
    ? [
        dev.pull_requests.length && `${dev.pull_requests.length} PR${dev.pull_requests.length > 1 ? 's' : ''}${open ? ` (${open} open)` : ''}`,
        dev.branches.length && `${dev.branches.length} branch${dev.branches.length > 1 ? 'es' : ''}`,
        dev.commits.length && `${dev.commits.length} commit${dev.commits.length > 1 ? 's' : ''}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : 'Nothing yet';
  const RemoveBtn = ({ l }: { l: DevLink }) =>
    issue.can_edit ? (
      <button className="hidden shrink-0 text-zinc-400 hover:text-red-600 group-hover:block" title="Unlink from this issue" onClick={() => remove(l)}>
        <X className="size-3.5" />
      </button>
    ) : null;
  const commits = allCommits ? dev.commits : dev.commits.slice(0, 5);

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <button onClick={toggle} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] font-semibold hover:bg-zinc-50 dark:hover:bg-zinc-900" aria-expanded={!closed}>
        Development
        {closed && <span className="min-w-0 flex-1 truncate text-xs font-normal text-zinc-500">{summary}</span>}
        {closed ? <ChevronRight className="ml-auto size-4 shrink-0 text-zinc-400" /> : <ChevronDown className="ml-auto size-4 shrink-0 text-zinc-400" />}
      </button>
      {!closed && (
        <div className="space-y-3 border-t border-zinc-100 px-3 py-2.5 text-sm dark:border-zinc-800/70">
          {dev.configured && dev.review_enabled && dev.my_seat.enabled && !dev.my_seat.linked && issue.can_edit && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-2.5 dark:border-amber-500/40 dark:bg-amber-500/10">
              <Bot className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 flex-1 text-xs">
                <div className="font-semibold text-amber-900 dark:text-amber-200">Your Claude seat isn't linked</div>
                <div className="mt-0.5 text-amber-800 dark:text-amber-300/90">Claude reviews the pull requests you open on your own Claude seat. Until you link it, your PRs are not reviewed.</div>
                <RouterLink to="/settings/claude" className="mt-1.5 inline-flex items-center gap-1 font-medium text-amber-900 underline dark:text-amber-200">
                  Link my Claude seat <ArrowRight className="size-3" />
                </RouterLink>
              </div>
            </div>
          )}
          {!total && <div className="text-xs text-zinc-500">No branch, commit or pull request mentions {issue.key} yet. Anything on Forgejo with {issue.key} in its name or message shows up here.</div>}

          {dev.pull_requests.length > 0 && (
            <div className="space-y-1.5">
              {dev.pull_requests.map((p) => {
                const st = PR_STYLE[p.state ?? 'open'] ?? PR_STYLE.open;
                return (
                  <div key={p.id} className="group flex items-start gap-2">
                    <span className="mt-0.5 shrink-0">{st.icon}</span>
                    <div className="min-w-0 flex-1">
                      <a href={p.url ?? '#'} target="_blank" rel="noreferrer" className="line-clamp-2 hover:underline">
                        <span className="text-zinc-500">#{p.ref}</span> {p.title}
                      </a>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
                        <span className={cx('rounded px-1.5 py-px text-[11px] font-medium', st.cls)}>{st.label}</span>
                        <span title={p.repo}>{shortRepo(p.repo)}</span>
                        {p.head && (
                          <span className="truncate font-mono text-[11px]" title={`${p.head} → ${p.base}`}>
                            {p.head} → {p.base}
                          </span>
                        )}
                      </div>
                    </div>
                    {issue.can_edit && p.state === 'open' && (
                      <button className="hidden shrink-0 text-zinc-400 hover:text-brand-600 group-hover:block" title="Review with Claude (on your Claude seat)" onClick={() => reviewAgain(p)}>
                        <Sparkles className="size-3.5" />
                      </button>
                    )}
                    <RemoveBtn l={p} />
                  </div>
                );
              })}
            </div>
          )}

          {dev.branches.length > 0 && (
            <div className="space-y-1">
              {dev.branches.map((b) => (
                <div key={b.id} className="group flex items-center gap-2">
                  <GitBranch className="size-4 shrink-0 text-zinc-500" />
                  <a href={b.url ?? '#'} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-xs hover:underline" title={`${b.repo} · ${b.ref}`}>
                    {b.ref}
                  </a>
                  <span className="shrink-0 text-xs text-zinc-500" title={b.repo}>
                    {shortRepo(b.repo)}
                  </span>
                  <CopyButton text={`git fetch origin && git switch ${b.ref}`} title="Copy checkout command" />
                  <RemoveBtn l={b} />
                </div>
              ))}
            </div>
          )}

          {dev.commits.length > 0 && (
            <div className="space-y-1">
              {commits.map((c) => (
                <div key={c.id} className="group flex items-start gap-2">
                  <GitCommitHorizontal className="mt-0.5 size-4 shrink-0 text-zinc-400" />
                  <div className="min-w-0 flex-1">
                    <a href={c.url ?? '#'} target="_blank" rel="noreferrer" className="line-clamp-1 text-xs hover:underline" title={c.title}>
                      <span className="font-mono text-zinc-500">{c.ref.slice(0, 7)}</span> {c.title}
                    </a>
                    <div className="text-[11px] text-zinc-500">
                      {[c.author_name, shortRepo(c.repo), c.occurred_at && timeAgo(c.occurred_at)].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <RemoveBtn l={c} />
                </div>
              ))}
              {dev.commits.length > 5 && (
                <button className="text-xs text-brand-600 hover:underline" onClick={() => setAllCommits(!allCommits)}>
                  {allCommits ? 'Show fewer' : `Show all ${dev.commits.length} commits`}
                </button>
              )}
            </div>
          )}

          {canEdit && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <Button size="sm" variant={dev.branches.length ? 'ghost' : 'secondary'} onClick={() => setModal('create')}>
                <Plus className="size-3.5" /> Create branch
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setModal('link')}>
                <Link2 className="size-3.5" /> Link branch
              </Button>
            </div>
          )}
          {!dev.configured && <div className="text-xs text-zinc-500">Forgejo is not connected (Settings → Integrations).</div>}
        </div>
      )}
      {modal === 'create' && <CreateBranchModal issue={issue} project={project} suggested={dev.suggested_branch} defaultRepo={dev.default_repo} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'link' && <LinkBranchModal issue={issue} defaultRepo={dev.default_repo} onClose={() => setModal(null)} onDone={refresh} />}
    </div>
  );
}

function RepoSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { data: repos = [], isLoading } = useForgejoRepos();
  if (isLoading) return <Spinner />;
  return (
    <select className={cx(inputCls, 'py-1')} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose a repository…</option>
      {repos.map((r) => (
        <option key={r.full_name} value={r.full_name}>
          {r.full_name}
          {r.archived ? ' (archived)' : ''}
        </option>
      ))}
    </select>
  );
}

function CreateBranchModal({ issue, suggested, defaultRepo, onClose, onDone }: { issue: IssueDetail; project: ProjectDetail; suggested: string; defaultRepo: string | null; onClose: () => void; onDone: () => void }) {
  const { data: repos = [] } = useForgejoRepos();
  const [repo, setRepo] = useState(defaultRepo ?? '');
  const [name, setName] = useState(suggested);
  const [base, setBase] = useState('');
  const [busy, setBusy] = useState(false);
  const repoDefault = repos.find((r) => r.full_name.toLowerCase() === repo.toLowerCase())?.default_branch ?? 'main';
  useEffect(() => setBase(''), [repo]);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api<{ branch: string; repo: string }>(`/api/issues/${issue.key}/development/branches`, { body: { repo, name: name.trim(), base: base.trim() || undefined } });
      toast(`Created ${r.branch} in ${r.repo}`);
      onDone();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Create a branch for ${issue.key}`} width={520}>
      <div className="space-y-3 p-4">
        <Field label="Repository">
          <RepoSelect value={repo} onChange={setRepo} />
        </Field>
        <Field label="Branch name" hint={`Keep ${issue.key} in the name: commits and pull requests on it then link here automatically.`}>
          <Input className="font-mono" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="From">
          <Input className="font-mono" value={base} onChange={(e) => setBase(e.target.value)} placeholder={repoDefault} />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!repo || !name.trim() || busy} onClick={submit}>
            <GitBranch className="size-4" /> Create branch
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function LinkBranchModal({ issue, defaultRepo, onClose, onDone }: { issue: IssueDetail; defaultRepo: string | null; onClose: () => void; onDone: () => void }) {
  const [repo, setRepo] = useState(defaultRepo ?? '');
  const [q, setQ] = useState('');
  const { data: branches = [], isFetching } = useQuery({
    queryKey: ['forgejo-branches', repo],
    queryFn: () => api<ForgejoBranch[]>(`/api/forgejo/branches?repo=${encodeURIComponent(repo)}`),
    enabled: !!repo,
  });
  const shown = branches.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())).slice(0, 50);
  const link = async (branch: string) => {
    try {
      await api(`/api/issues/${issue.key}/development/links`, { body: { repo, branch } });
      toast(`Linked ${branch}`);
      onDone();
      onClose();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Link a branch to ${issue.key}`} width={560}>
      <div className="space-y-3 p-4">
        <Field label="Repository">
          <RepoSelect value={repo} onChange={setRepo} />
        </Field>
        {repo && (
          <>
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter branches…" />
            <div className="max-h-72 divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {isFetching && !branches.length && (
                <div className="flex justify-center p-4">
                  <Spinner />
                </div>
              )}
              {!isFetching && !shown.length && <div className="p-3 text-xs text-zinc-500">No branches match.</div>}
              {shown.map((b) => (
                <button key={b.name} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900" onClick={() => link(b.name)}>
                  <GitBranch className="size-4 shrink-0 text-zinc-500" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{b.name}</span>
                  <span className="hidden max-w-[40%] truncate text-xs text-zinc-500 sm:block">{b.message}</span>
                  {b.updated_at && <span className="shrink-0 text-xs text-zinc-400">{timeAgo(b.updated_at)}</span>}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 text-xs text-zinc-500">
              <ExternalLink className="size-3" /> Pull requests opened from the branch are linked too.
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
