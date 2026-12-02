import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Clock, Copy, ExternalLink, Plus, Tray, X } from '../icons';
import { api, useIssues, useProject, useUserMap, type Issue } from '../api';
import { Avatar, Button, Empty, Field, Input, Markdown, MarkdownEditor, Modal, PRIORITIES, PRIORITY_LABEL, Popover, PriorityIcon, SelectMenu, Spinner, StateIcon, cx, fmtDate, timeAgo, toast, toastError } from '../ui';

const TABS = [
  { id: 'pending', label: 'Open' },
  { id: 'snoozed', label: 'Snoozed' },
  { id: 'accepted', label: 'Accepted' },
  { id: 'declined', label: 'Declined' },
  { id: 'duplicate', label: 'Duplicate' },
] as const;

export function IntakePage() {
  const { key } = useParams();
  const { data: project } = useProject(key);
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('pending');
  const { data: items = [], isLoading } = useIssues(key, { orderBy: 'created' }, { intake: tab });
  const [selected, setSelected] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const current = items.find((i) => i.key === selected) ?? items[0];

  useEffect(() => {
    if (selected && !items.some((i) => i.key === selected)) setSelected(null);
  }, [items, selected]);

  const canTriage = project?.my_role === 'admin' || project?.my_role === 'member';

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <Tray className="size-4 text-zinc-500" />
        <span className="font-medium">Intake</span>
        <span className="text-sm text-zinc-500">{project?.name}</span>
        <div className="flex rounded-md bg-zinc-100 p-0.5 text-xs dark:bg-zinc-800">
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)} className={cx('rounded px-2 py-1', tab === t.id && 'bg-white shadow-sm dark:bg-zinc-700')}>
              {t.label}
            </button>
          ))}
        </div>
        <Button size="sm" variant="primary" className="ml-auto" onClick={() => setNewOpen(true)}>
          <Plus className="size-3.5" /> New request
        </Button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="w-96 shrink-0 overflow-y-auto border-r border-zinc-200 dark:border-zinc-800 scrollbar-thin">
          {isLoading ? (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          ) : !items.length ? (
            <Empty icon={<Tray className="size-10" />} title={tab === 'pending' ? 'Intake is clear' : 'Nothing here'}>
              {tab === 'pending' && 'Requests from viewers, guests and Slack users without member rights land here for triage before they reach the board.'}
            </Empty>
          ) : (
            items.map((i) => (
              <button
                key={i.id}
                onClick={() => setSelected(i.key)}
                className={cx('block w-full border-b border-zinc-100 px-4 py-3 text-left dark:border-zinc-800', current?.id === i.id ? 'bg-zinc-100 dark:bg-zinc-800/70' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900')}
              >
                <div className="flex items-center gap-2 text-xs text-zinc-500">
                  <PriorityIcon priority={i.priority} className="size-3.5" />
                  {i.key}
                  {i.intake_source && <SourceBadge source={i.intake_source} />}
                  <span className="ml-auto">{timeAgo(i.created_at)}</span>
                </div>
                <div className="mt-1 truncate text-sm font-medium">{i.title}</div>
              </button>
            ))
          )}
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto">
          {current && project ? <IntakeDetail issue={current} canTriage={canTriage} /> : !isLoading && items.length === 0 ? null : <div className="p-8 text-sm text-zinc-500">Select a request</div>}
        </div>
      </div>
      {key && <NewRequestModal open={newOpen} onClose={() => setNewOpen(false)} projectKey={key} />}
    </div>
  );
}

function SourceBadge({ source }: { source: string }) {
  return <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">{source}</span>;
}

function IntakeDetail({ issue, canTriage }: { issue: Issue; canTriage: boolean }) {
  const { data: project } = useProject(issue.project_key);
  const users = useUserMap();
  const qc = useQueryClient();
  const reporter = issue.reporter_id ? users.get(issue.reporter_id) : null;
  const [declineOpen, setDeclineOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [dupQuery, setDupQuery] = useState('');
  const { data: dupResults = [] } = useQuery({
    queryKey: ['dup-search', issue.project_key, dupQuery],
    queryFn: () => api<Issue[]>(`/api/issues?project=${issue.project_key}&q=${encodeURIComponent(dupQuery)}&limit=10`),
    enabled: dupQuery.trim().length > 1,
  });

  const act = async (body: Record<string, any>, msg: string) => {
    setBusy(true);
    try {
      await api(`/api/issues/${issue.key}/intake`, { body });
      toast(msg);
      qc.invalidateQueries({ queryKey: ['issues'] });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  if (!project) return null;
  const openStates = project.states.filter((s) => s.category !== 'completed' && s.category !== 'cancelled');
  return (
    <div className="w-full max-w-4xl px-6 py-6 lg:px-8">
      <div className="mb-2 flex items-center gap-2 text-xs text-zinc-500">
        {issue.key}
        {issue.intake_source && <SourceBadge source={issue.intake_source} />}
        <span className="capitalize">{issue.intake_status}</span>
      </div>
      <h1 className="text-xl font-semibold">{issue.title}</h1>
      <div className="mt-2 flex items-center gap-2 text-sm text-zinc-500">
        <Avatar user={reporter} size={18} />
        {reporter?.name ?? 'Unknown'} · {fmtDate(issue.created_at)} · <PriorityIcon priority={issue.priority} className="size-3.5" /> {PRIORITY_LABEL[issue.priority]}
      </div>

      {canTriage && issue.intake_status !== 'accepted' && (
        <div className="mt-5 flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900/40">
          <Popover trigger={({ toggle }) => (
            <Button variant="primary" size="sm" onClick={toggle} disabled={busy}>
              <Check className="size-3.5" /> Accept
            </Button>
          )}>
            {(close) => (
              <div>
                <div className="px-2 py-1 text-xs text-zinc-500">Accept into state</div>
                <SelectMenu
                  options={openStates.map((s) => ({ value: s.id, label: s.name, icon: <StateIcon category={s.category} color={s.color} /> }))}
                  value={null}
                  onChange={(v) => {
                    close();
                    act({ action: 'accept', state_id: v }, `${issue.key} accepted`);
                  }}
                />
              </div>
            )}
          </Popover>
          <Button size="sm" onClick={() => setDeclineOpen(true)} disabled={busy}>
            <X className="size-3.5" /> Decline
          </Button>
          <Popover width={240} trigger={({ toggle }) => (
            <Button size="sm" onClick={toggle} disabled={busy}>
              <Clock className="size-3.5" /> Snooze
            </Button>
          )}>
            {(close) => (
              <div className="space-y-1 p-1">
                {[
                  ['Tomorrow', 1],
                  ['In 3 days', 3],
                  ['Next week', 7],
                  ['In a month', 30],
                ].map(([l, d]) => (
                  <button
                    key={l}
                    onClick={() => {
                      close();
                      act({ action: 'snooze', until: new Date(Date.now() + (d as number) * 86400_000).toISOString() }, `Snoozed until ${fmtDate(new Date(Date.now() + (d as number) * 86400_000).toISOString())}`);
                    }}
                    className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    {l}
                  </button>
                ))}
              </div>
            )}
          </Popover>
          <Popover width={320} trigger={({ toggle }) => (
            <Button size="sm" onClick={toggle} disabled={busy}>
              <Copy className="size-3.5" /> Duplicate of…
            </Button>
          )}>
            {(close) => (
              <div className="p-1">
                <input autoFocus value={dupQuery} onChange={(e) => setDupQuery(e.target.value)} placeholder="Search the original issue…" className="mb-1 w-full rounded-md bg-zinc-100 px-2 py-1.5 text-sm outline-none dark:bg-zinc-800" />
                <div className="max-h-60 overflow-y-auto">
                  {dupResults
                    .filter((d) => d.id !== issue.id)
                    .map((d) => (
                      <button
                        key={d.id}
                        onClick={() => {
                          close();
                          act({ action: 'duplicate', duplicateOf: d.key }, `Marked as duplicate of ${d.key}`);
                        }}
                        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <span className="text-xs text-zinc-500">{d.key}</span>
                        <span className="truncate">{d.title}</span>
                      </button>
                    ))}
                  {dupQuery.trim().length > 1 && !dupResults.length && <div className="px-2 py-2 text-xs text-zinc-500">No matches</div>}
                </div>
              </div>
            )}
          </Popover>
          <Link to={`/issue/${issue.key}`} className="ml-auto inline-flex items-center gap-1 text-sm text-brand-600 hover:underline">
            Open full issue <ExternalLink className="size-3.5" />
          </Link>
        </div>
      )}
      {!canTriage && <p className="mt-4 rounded-lg bg-zinc-50 p-3 text-sm text-zinc-500 dark:bg-zinc-900">Project members will review this request.</p>}

      <div className="mt-6">{issue.description.trim() ? <Markdown text={issue.description} /> : <p className="text-sm italic text-zinc-400">No description</p>}</div>

      <Modal open={declineOpen} onClose={() => setDeclineOpen(false)} title={`Decline ${issue.key}`} width={480}>
        <div className="space-y-3 p-4">
          <Field label="Reason (posted as a comment)">
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-sm outline-none dark:border-zinc-700 dark:bg-zinc-900" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeclineOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setDeclineOpen(false);
                act({ action: 'decline', reason: reason || undefined }, `${issue.key} declined`);
                setReason('');
              }}
            >
              Decline
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function NewRequestModal({ open, onClose, projectKey }: { open: boolean; onClose: () => void; projectKey: string }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Issue['priority']>('none');
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const submit = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const i = await api<Issue>(`/api/projects/${projectKey}/intake`, { body: { title, description, priority } });
      toast(`Request ${i.key} submitted`);
      qc.invalidateQueries({ queryKey: ['issues'] });
      setTitle('');
      setDescription('');
      setPriority('none');
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="New intake request" width={600}>
      <div className="space-y-3 p-4">
        <Field label="Title">
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <MarkdownEditor value={description} onChange={setDescription} onSubmit={submit} placeholder="What's the problem or request?" />
        <div className="flex items-center gap-2">
          <Popover width={200} trigger={({ toggle }) => (
            <Button size="sm" onClick={toggle}>
              <PriorityIcon priority={priority} /> {PRIORITY_LABEL[priority]}
            </Button>
          )}>
            {(close) => (
              <SelectMenu
                options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))}
                value={priority}
                onChange={(v) => {
                  setPriority(v);
                  close();
                }}
              />
            )}
          </Popover>
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submit} disabled={busy || !title.trim()}>
              {busy && <Spinner className="size-3" />} Submit
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
