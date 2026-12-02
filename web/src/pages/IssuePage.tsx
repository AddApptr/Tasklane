import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  ChevronRight,
  GitBranch,
  BellOff,
  Clock,
  Copy,
  ExternalLink,
  FolderInput,
  Link2,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  SmilePlus,
  Trash2,
  Archive,
  X,
  ArchiveRestore,
  GitPullRequest,
  Zap,
} from 'lucide-react';
import {
  api,
  useIssue,
  useProject,
  useProjects,
  useTimeline,
  useUpdateIssue,
  useUserMap,
  useMe,
  useEpics,
  type Epic,
  type Activity,
  type Comment,
  type Issue,
  type IssueDetail,
  type ProjectDetail,
  type RunSummary,
  type TimelineItem,
  type User,
} from '../api';
import {
  Avatar,
  Button,
  Empty,
  IMAGE_MIME,
  Markdown,
  MarkdownEditor,
  MenuItem,
  Modal,
  Popover,
  SelectMenu,
  Spinner,
  StateIcon,
  TypeIcon,
  cx,
  ColorPicker,
  epicColor,
  estimateLabel,
  fmtDate,
  PRIORITY_LABEL,
  timeAgo,
  toast,
  toastError,
  type FileUploader,
} from '../ui';
import { ProjectIcon } from '../components/appearance';
import { EmojiPicker } from '../components/emoji';
import { AssigneePicker, CyclePicker, DatePicker, EpicPicker, EstimatePicker, LabelPicker, PriorityPicker, PropRow, StatePicker, TypePicker } from '../components/properties';
import { ClaudePanel, CLAUDE, RunStatusBadge } from '../components/ClaudePanel';
import { DevelopmentPanel } from '../components/DevelopmentPanel';

type Ctx = { issue: IssueDetail; project: ProjectDetail; users: Map<string, User>; refresh: () => void };

type Attachment = IssueDetail['attachments'][number];
/** Store one file as an attachment of the issue (one request per file, max 25 MB). */
function uploadAttachment(issueKey: string, file: File): Promise<Attachment> {
  const form = new FormData();
  form.append('file', file);
  return api<Attachment>(`/api/issues/${issueKey}/attachments`, { form });
}
const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
/** True over an editor that takes dropped files itself (it puts them into its text). */
const overFileEditor = (e: React.DragEvent) => !!(e.target as Element).closest?.('[data-file-drop]');

export function IssuePanel({ issueKey, mode, onClose }: { issueKey: string; mode: 'peek' | 'page'; onClose: () => void }) {
  const { data: issue, isLoading, error } = useIssue(issueKey);
  const { data: project } = useProject(issue?.project_key);
  const users = useUserMap();
  const qc = useQueryClient();

  useEffect(() => {
    if (mode !== 'peek') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === 'Escape' && !['INPUT', 'TEXTAREA'].includes(t.tagName) && !t.isContentEditable && !document.querySelector('.fixed.inset-0')) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mode, onClose]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['issue', issueKey] });
    qc.invalidateQueries({ queryKey: ['timeline', issueKey] });
    qc.invalidateQueries({ queryKey: ['issues'] });
  };

  /**
   * Like Jira: the whole issue takes dropped files as attachments. Over an editor that takes files itself (the
   * description while it is being edited) the drop belongs to that editor, which puts the file into the text.
   */
  const [fileDrag, setFileDrag] = useState<'issue' | 'editor' | null>(null);
  /** An editor that takes files is open: it stays visible above the overlay, so the overlay's message moves out of its way. */
  const [fileEditorOpen, setFileEditorOpen] = useState(false);
  const attach = async (files: File[]) => {
    if (!issue || !files.length) return;
    let done = 0;
    try {
      for (const f of files) {
        await uploadAttachment(issue.key, f);
        done++;
      }
    } catch (e) {
      toastError(e);
    }
    if (done) toast(done === 1 ? `Attached ${files[0].name}` : `Attached ${done} files`);
    refresh();
  };

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }
  if (error || !issue) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex justify-end p-2">
          <Button variant="ghost" size="sm" onClick={onClose}><X className="size-4" /></Button>
        </div>
        <Empty title="Issue not found">It may have been deleted or moved, or you don't have access.</Empty>
      </div>
    );
  }
  if (!project) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }
  const ctx: Ctx = { issue, project, users, refresh };
  const peek = mode === 'peek';

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      data-file-drag={fileDrag ?? undefined}
      onDragOver={(e) => {
        if (!issue.can_edit || !isFileDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setFileDrag(overFileEditor(e) ? 'editor' : 'issue');
        setFileEditorOpen(!!e.currentTarget.querySelector('[data-file-drop]'));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDrag(null);
      }}
      onDrop={(e) => {
        setFileDrag(null);
        if (!issue.can_edit || !isFileDrag(e)) return;
        // Never let the browser open the file instead; an editor that takes files has already dealt with its drop.
        e.preventDefault();
        if (!overFileEditor(e)) void attach(Array.from(e.dataTransfer.files));
      }}
    >
      {fileDrag && (
        <>
          <div className={cx('pointer-events-none absolute inset-0 z-30 bg-white/90 transition-opacity dark:bg-zinc-950/90', fileDrag === 'editor' && 'opacity-60')} />
          {fileDrag === 'issue' && (
            <div className={cx('pointer-events-none absolute inset-x-0 z-50 flex justify-center px-4', fileEditorOpen ? 'top-3' : 'top-1/2 -translate-y-1/2')}>
              <div className={cx('flex items-center gap-3 rounded-xl border-2 border-dashed border-brand-500 bg-white text-left shadow-lg dark:bg-zinc-900', fileEditorOpen ? 'px-4 py-2' : 'px-8 py-6')}>
                <Paperclip className="size-5 shrink-0 text-brand-600" />
                <div>
                  <div className="text-sm font-medium">Drop to attach to {issue.key}</div>
                  <div className="text-xs text-zinc-500">{fileEditorOpen ? 'Drop on the description to put it into the text instead · max 25 MB' : 'Max 25 MB per file'}</div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
      <Header ctx={ctx} mode={mode} onClose={onClose} />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className={cx('flex w-full gap-8 px-6 py-5', peek ? 'flex-col' : 'max-w-[1400px] flex-col lg:flex-row lg:px-8')}>
          <div className="min-w-0 flex-1 space-y-6">
            {issue.archived_at && (
              <div className="flex items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                <Archive className="size-4" /> This issue is archived.
                <button
                  className="ml-auto inline-flex items-center gap-1 underline"
                  onClick={async () => {
                    try {
                      await api(`/api/issues/${issue.key}/archive`, { method: 'DELETE' });
                      refresh();
                    } catch (e) {
                      toastError(e);
                    }
                  }}
                >
                  <ArchiveRestore className="size-3.5" /> Restore
                </button>
              </div>
            )}
            {issue.intake_status && issue.intake_status !== 'accepted' && (
              <div className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800 dark:bg-sky-900/30 dark:text-sky-200">
                Intake request · <span className="capitalize">{issue.intake_status}</span>
                {issue.intake_source ? ` · via ${issue.intake_source}` : ''} —{' '}
                <Link className="underline" to={`/p/${project.key}/intake`}>
                  triage in Intake
                </Link>
              </div>
            )}
            <TitleEditor ctx={ctx} />
            <QuickActions ctx={ctx} />
            {peek && <StatusBar ctx={ctx} />}
            <DescriptionEditor ctx={ctx} />
            {peek && <PropertiesCard ctx={ctx} />}
            {peek && <DevelopmentPanel issue={issue} project={project} />}
            <ClaudePanel issue={issue} project={project} onChanged={refresh} />
            <SubIssues ctx={ctx} />
            <Relations ctx={ctx} />
            <Attachments ctx={ctx} />
            <Timeline ctx={ctx} />
          </div>
          {!peek && (
            <aside className="w-full shrink-0 space-y-3 lg:sticky lg:top-0 lg:w-[340px] lg:self-start">
              <StatusBar ctx={ctx} />
              <PropertiesCard ctx={ctx} />
              <DevelopmentPanel issue={issue} project={project} />
              <TimeTracking ctx={ctx} />
            </aside>
          )}
          {peek && <TimeTracking ctx={ctx} />}
        </div>
      </div>
    </div>
  );
}

// ---------- Header ----------
function Header({ ctx, mode, onClose }: { ctx: Ctx; mode: 'peek' | 'page'; onClose: () => void }) {
  const { issue, project, refresh } = ctx;
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const { data: projects = [] } = useProjects();
  const qc = useQueryClient();
  const url = `${location.origin}/issue/${issue.key}`;
  const closed = ['completed', 'cancelled'].includes(issue.state.category);

  const toggleWatch = async () => {
    try {
      await api(`/api/issues/${issue.key}/watch`, { method: issue.watching ? 'DELETE' : 'PUT' });
      refresh();
      toast(issue.watching ? 'Unsubscribed' : 'Subscribed to updates');
    } catch (e) {
      toastError(e);
    }
  };

  const afterGone = () => {
    qc.invalidateQueries({ queryKey: ['issues'] });
    if (mode === 'peek') onClose();
    else nav(`/p/${project.key}/issues`);
  };

  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
      {mode === 'page' && (
        <Button variant="ghost" size="sm" onClick={onClose} title="Back">
          <ArrowLeft className="size-4" />
        </Button>
      )}
      <nav className="flex min-w-0 items-center gap-1.5 text-sm">
        <Link to={`/p/${project.key}/issues`} className="flex items-center gap-1.5 text-zinc-500 hover:text-zinc-900 dark:hover:text-white">
          <ProjectIcon project={project} size={18} />
          <span className="hidden sm:inline">{project.name}</span>
        </Link>
        <span className="text-zinc-300">/</span>
        {issue.parent && (
          <>
            <Link to={`?peek=${issue.parent.key}`} className="flex min-w-0 items-center gap-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-white" title={issue.parent.title}>
              <span className="truncate">{issue.parent.key}</span>
            </Link>
            <span className="text-zinc-300">/</span>
          </>
        )}
        <TypeIcon type={issue.type} className="size-3.5" />
        <button
          className="font-medium hover:underline"
          title="Copy issue key"
          onClick={() => {
            navigator.clipboard?.writeText(issue.key);
            toast(`Copied ${issue.key}`);
          }}
        >
          {issue.key}
        </button>
      </nav>
      <div className="ml-auto flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="sm"
          title="Copy link"
          onClick={() => {
            navigator.clipboard?.writeText(url);
            toast('Link copied');
          }}
        >
          <Link2 className="size-4" />
        </Button>
        <Button variant="ghost" size="sm" title={issue.watching ? 'Unsubscribe' : 'Subscribe'} onClick={toggleWatch}>
          {issue.watching ? <Bell className="size-4 text-brand-600" /> : <BellOff className="size-4" />}
        </Button>
        {mode === 'peek' && (
          <Button variant="ghost" size="sm" title="Open full page" onClick={() => nav(`/issue/${issue.key}`)}>
            <ExternalLink className="size-4" />
          </Button>
        )}
        <Popover
          align="end"
          width={220}
          trigger={({ toggle }) => (
            <Button variant="ghost" size="sm" onClick={toggle} title="More">
              <MoreHorizontal className="size-4" />
            </Button>
          )}
        >
          {(close) => (
            <>
              <MenuItem
                icon={<Copy className="size-4" />}
                onClick={() => {
                  navigator.clipboard?.writeText(issue.key);
                  toast(`Copied ${issue.key}`);
                  close();
                }}
              >
                Copy issue key
              </MenuItem>
              <MenuItem
                icon={<Copy className="size-4" />}
                onClick={() => {
                  navigator.clipboard?.writeText(`git checkout -b ${issue.key.toLowerCase()}-${issue.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/-$/, '')}`);
                  toast('Branch command copied');
                  close();
                }}
              >
                Copy git branch
              </MenuItem>
              {issue.can_edit && (
                <MenuItem
                  icon={<FolderInput className="size-4" />}
                  onClick={() => {
                    setMoveOpen(true);
                    close();
                  }}
                >
                  Move to project…
                </MenuItem>
              )}
              {issue.can_edit && closed && !issue.archived_at && (
                <MenuItem
                  icon={<Archive className="size-4" />}
                  onClick={async () => {
                    close();
                    try {
                      await api(`/api/issues/${issue.key}/archive`, { method: 'POST', body: {} });
                      toast(`${issue.key} archived`);
                      refresh();
                    } catch (e) {
                      toastError(e);
                    }
                  }}
                >
                  Archive
                </MenuItem>
              )}
              {issue.can_edit && (
                <MenuItem
                  danger
                  icon={<Trash2 className="size-4" />}
                  onClick={() => {
                    setConfirmDelete(true);
                    close();
                  }}
                >
                  Delete
                </MenuItem>
              )}
            </>
          )}
        </Popover>
        {mode === 'peek' && (
          <Button variant="ghost" size="sm" title="Close (Esc)" onClick={onClose}>
            <X className="size-4" />
          </Button>
        )}
      </div>

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} width={440} title={`Delete ${issue.key}?`}>
        <div className="space-y-4 p-4 text-sm">
          <p className="text-zinc-600 dark:text-zinc-300">
            This permanently deletes the issue with its comments, activity and attachments. Sub-issues are kept but lose their parent. This cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={async () => {
                try {
                  await api(`/api/issues/${issue.key}`, { method: 'DELETE' });
                  toast(`${issue.key} deleted`);
                  setConfirmDelete(false);
                  afterGone();
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              Delete issue
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={moveOpen} onClose={() => setMoveOpen(false)} width={420} title={`Move ${issue.key} to…`}>
        <div className="p-3">
          <SelectMenu
            options={projects.filter((p) => p.key !== project.key && !p.archived && !p.source_project_ids && p.my_role && p.my_role !== 'viewer').map((p) => ({ value: p.key, label: p.name, hint: p.key }))}
            value={null}
            onChange={async (k: string) => {
              try {
                const moved = await api<Issue>(`/api/issues/${issue.key}/move`, { body: { project: k } });
                toast(`Moved to ${moved.key}`);
                setMoveOpen(false);
                qc.invalidateQueries({ queryKey: ['issues'] });
                if (mode === 'peek') {
                  params.set('peek', moved.key);
                  setParams(params);
                } else nav(`/issue/${moved.key}`, { replace: true });
              } catch (e) {
                toastError(e);
              }
            }}
            placeholder="Choose a project…"
          />
          <p className="px-1 pt-2 text-xs text-zinc-500">The issue gets a new key. Comments, activity, attachments, worklogs, links and its epic move with it; the sprint stays behind.</p>
        </div>
      </Modal>
    </div>
  );
}

// ---------- Title & description ----------
function TitleEditor({ ctx }: { ctx: Ctx }) {
  const { issue } = ctx;
  const [title, setTitle] = useState(issue.title);
  const update = useUpdateIssue();
  useEffect(() => setTitle(issue.title), [issue.title]);
  const save = () => {
    const t = title.trim();
    if (!t) return setTitle(issue.title);
    if (t !== issue.title) update.mutate({ key: issue.key, patch: { title: t } }, { onError: toastError });
  };
  return (
    <textarea
      value={title}
      readOnly={!issue.can_edit}
      rows={1}
      onChange={(e) => setTitle(e.target.value.replace(/\n/g, ''))}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        } else if (e.key === 'Escape') {
          setTitle(issue.title);
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      ref={(el) => {
        if (el) {
          el.style.height = 'auto';
          el.style.height = el.scrollHeight + 'px';
        }
      }}
      className="w-full resize-none overflow-hidden bg-transparent text-2xl font-semibold leading-tight outline-none"
    />
  );
}

function DescriptionEditor({ ctx }: { ctx: Ctx }) {
  const { issue, refresh } = ctx;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(issue.description);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(issue.description);
  }, [issue.description, editing]);
  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/issues/${issue.key}`, { method: 'PATCH', body: { description: draft } });
      setEditing(false);
      refresh();
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  };
  /** A checklist box ticked in the rendered description: save just that change. */
  const tick = async (description: string) => {
    try {
      await api(`/api/issues/${issue.key}`, { method: 'PATCH', body: { description } });
    } catch (e) {
      toastError(e);
    } finally {
      refresh();
    }
  };
  /** A file put into the text is stored as an attachment of the issue; the text refers to it by its address. */
  const uploadFile: FileUploader = async (file) => {
    const a = await uploadAttachment(issue.key, file);
    refresh();
    return { url: `/api/attachments/${a.id}`, name: a.filename, image: IMAGE_MIME.test(a.mime) };
  };
  if (editing) {
    return (
      <Section title="Description">
        <div className="space-y-2">
        <MarkdownEditor autoFocus value={draft} onChange={setDraft} onSubmit={save} minRows={14} uploadFile={uploadFile} placeholder="Describe the issue, acceptance criteria, links… Paste or drop images right into the text." />
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setDraft(issue.description);
              setEditing(false);
            }}
          >
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={saving}>
            {saving && <Spinner className="size-3" />} Save <kbd className="text-[10px] opacity-70">⌘↵</kbd>
          </Button>
        </div>
        </div>
      </Section>
    );
  }
  return (
    <Section
      title="Description"
      actions={
        issue.can_edit &&
        issue.description.trim() && (
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)} title="Edit description">
            <Pencil className="size-3.5" /> Edit
          </Button>
        )
      }
    >
      {issue.description.trim() ? (
        // Like Jira: a click anywhere in the description opens the editor, except on things that act on a click
        // themselves (links, checklist boxes) and when the click ended a text selection.
        <div
          onClick={(e) => {
            if (!issue.can_edit || (e.target as HTMLElement).closest('a, input, button, summary') || window.getSelection()?.toString()) return;
            setEditing(true);
          }}
          className={cx('-mx-2 -my-1 rounded-md px-2 py-1 transition-colors', issue.can_edit && 'cursor-text hover:bg-zinc-900/5 dark:hover:bg-zinc-800/60')}
        >
          <Markdown text={issue.description} onChange={issue.can_edit ? tick : undefined} />
        </div>
      ) : (
        <button disabled={!issue.can_edit} onClick={() => setEditing(true)} className="text-sm text-zinc-400 hover:text-zinc-600">
          {issue.can_edit ? 'Add a description…' : 'No description'}
        </button>
      )}
    </Section>
  );
}

function Section({ title, count, actions, children }: { title: string; count?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {count != null && <span className="text-xs text-zinc-500">{count}</span>}
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      {children}
    </section>
  );
}

// ---------- Properties ----------
/** Quick actions fire this event; the matching section (attachments, sub-issues, relations) reacts. */
const ACTION_EVENT = 'tl-issue-action';
type IssueAction = 'attach' | 'child' | 'link';
const fireAction = (a: IssueAction) => window.dispatchEvent(new CustomEvent(ACTION_EVENT, { detail: a }));
function useIssueAction(action: IssueAction, fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const h = (e: Event) => (e as CustomEvent).detail === action && ref.current();
    window.addEventListener(ACTION_EVENT, h);
    return () => window.removeEventListener(ACTION_EVENT, h);
  }, [action]);
}

/** Jira's row of buttons under the title. */
function QuickActions({ ctx }: { ctx: Ctx }) {
  const { issue } = ctx;
  if (!issue.can_edit) return null;
  const btn = 'inline-flex h-7 items-center gap-1.5 rounded-md bg-zinc-900/[0.06] px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-900/10 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700';
  return (
    <div className="-mt-3 flex flex-wrap gap-1.5">
      <button className={btn} onClick={() => fireAction('attach')}>
        <Paperclip className="size-3.5" /> Attach
      </button>
      <button className={btn} onClick={() => fireAction('child')}>
        <GitBranch className="size-3.5" /> Add sub-issue
      </button>
      <button className={btn} onClick={() => fireAction('link')}>
        <Link2 className="size-3.5" /> Link issue
      </button>
    </div>
  );
}

const STATUS_TONE: Record<string, string> = {
  backlog: 'bg-zinc-200 text-zinc-800 hover:bg-zinc-300 dark:bg-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-600',
  unstarted: 'bg-zinc-200 text-zinc-800 hover:bg-zinc-300 dark:bg-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-600',
  started: 'bg-blue-600 text-white hover:bg-blue-700',
  completed: 'bg-green-600 text-white hover:bg-green-700',
  cancelled: 'bg-red-100 text-red-800 hover:bg-red-200 dark:bg-red-500/20 dark:text-red-200',
  archived: 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
};

/** Prominent status dropdown (Jira-style), plus quick priority/estimate glance. */
function StatusBar({ ctx }: { ctx: Ctx }) {
  const { issue, project } = ctx;
  const update = useUpdateIssue();
  const set = (patch: Record<string, any>) => update.mutate({ key: issue.key, patch }, { onError: toastError });
  const cats: Record<string, string> = { backlog: 'Backlog', unstarted: 'To do', started: 'In progress', completed: 'Done', cancelled: 'Cancelled' };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Popover
        width={240}
        trigger={({ toggle }) => (
          // An archived issue reads as "Archived": its workflow state is kept underneath and comes back on restore.
          <button
            disabled={!issue.can_edit || !!issue.archived_at}
            onClick={toggle}
            title={issue.archived_at ? `Archived (was ${issue.state.name}). Restore the issue to change its status.` : undefined}
            className={cx('inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-semibold transition disabled:cursor-default', issue.archived_at ? STATUS_TONE.archived : STATUS_TONE[issue.state.category])}
          >
            {issue.archived_at ? <><Archive className="size-3.5" /> Archived</> : issue.state.name}
            {issue.can_edit && !issue.archived_at && <ChevronDown className="size-4 opacity-80" />}
          </button>
        )}
      >
        {(close) => (
          <SelectMenu
            options={project.states.map((s) => ({ value: s.id, label: s.name, icon: <StateIcon category={s.category} color={s.color} />, hint: cats[s.category] }))}
            value={issue.state_id}
            onChange={(v) => {
              set({ state_id: v });
              close();
            }}
          />
        )}
      </Popover>
      {issue.state.category === 'completed' && issue.completed_at && <span className="text-xs text-zinc-500">✓ Done {timeAgo(issue.completed_at)}</span>}
    </div>
  );
}

function useCollapsed(key: string, initial = false) {
  const storeKey = `tl-issue-card:${key}`;
  const [closed, setClosed] = useState(() => {
    try {
      const v = localStorage.getItem(storeKey);
      return v == null ? initial : v === '1';
    } catch {
      return initial;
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

function DetailsCard({ id, title, summary, children }: { id: string; title: string; summary?: ReactNode; children: ReactNode }) {
  const [closed, toggle] = useCollapsed(id);
  return (
    <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <button onClick={toggle} className="flex w-full items-center gap-2 border-zinc-200 px-3 py-2.5 text-left text-[13px] font-semibold hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900" aria-expanded={!closed}>
        {title}
        {closed && summary && <span className="min-w-0 flex-1 truncate text-xs font-normal text-zinc-500">{summary}</span>}
        {closed ? <ChevronRight className="ml-auto size-4 shrink-0 text-zinc-400" /> : <ChevronDown className="ml-auto size-4 shrink-0 text-zinc-400" />}
      </button>
      {!closed && <div className="border-t border-zinc-100 px-3 py-2 dark:border-zinc-800/70 [&_.grid]:py-1">{children}</div>}
    </div>
  );
}

function PropertiesCard({ ctx }: { ctx: Ctx }) {
  const { issue, project, users } = ctx;
  const update = useUpdateIssue();
  const set = (patch: Record<string, any>) => update.mutate({ key: issue.key, patch }, { onError: toastError });
  const dis = !issue.can_edit;
  const reporter = issue.reporter_id ? users.get(issue.reporter_id) : undefined;
  const assigneeNames = issue.assignee_ids.map((id) => users.get(id)?.name).filter(Boolean).join(', ');
  const sprint = issue.cycle_id ? project.cycles.find((c) => c.id === issue.cycle_id)?.name : undefined;
  const fullDate = (d: string) => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="space-y-3">
      <DetailsCard id="details" title="Details" summary={assigneeNames || 'Unassigned'}>
        <PropRow label="Assignees"><AssigneePicker variant="row" project={project} value={issue.assignee_ids} onChange={(v) => set({ assignee_ids: v })} disabled={dis} /></PropRow>
        <PropRow label="Reporter">
          <span className="flex items-center gap-1.5 px-2 text-sm">
            <Avatar user={reporter} size={20} /> {reporter?.name ?? '—'}
          </span>
        </PropRow>
        <PropRow label="Priority"><PriorityPicker variant="row" value={issue.priority} onChange={(v) => set({ priority: v })} disabled={dis} /></PropRow>
        <PropRow label="Labels"><LabelPicker variant="row" project={project} value={issue.label_ids} onChange={(v) => set({ label_ids: v })} disabled={dis} /></PropRow>
        <PropRow label="Type"><TypePicker variant="row" project={project} value={issue.type_id} onChange={(v) => set({ type_id: v })} disabled={dis} /></PropRow>
        <ParentRow ctx={ctx} />
        {/* Epics carry a colour that every issue of theirs shows (epic chips on boards, lists and the backlog). */}
        {!!issue.type?.is_epic && (
          <PropRow label="Colour">
            <span className="flex items-center gap-2 px-2">
              {dis ? (
                <span className="size-6 rounded-md border border-black/10 dark:border-white/10" style={{ background: epicColor(issue) }} />
              ) : (
                <ColorPicker value={epicColor(issue)} onChange={(c) => set({ color: c })} />
              )}
              {issue.color && !dis && (
                <button type="button" onClick={() => set({ color: null })} className="text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
                  Reset
                </button>
              )}
            </span>
          </PropRow>
        )}
      </DetailsCard>
      <DetailsCard id="planning" title="Planning" summary={[sprint, issue.estimate != null && `${estimateLabel(project.estimate_scale, issue.estimate)} pts`, issue.due_date && `due ${fmtDate(issue.due_date)}`].filter(Boolean).join(' · ') || 'Not planned'}>
        <PropRow label="Sprint"><CyclePicker variant="row" project={project} value={issue.cycle_id} onChange={(v) => set({ cycle_id: v })} disabled={dis} /></PropRow>
        <PropRow label="Story points"><EstimatePicker variant="row" project={project} value={issue.estimate} onChange={(v) => set({ estimate: v })} disabled={dis} /></PropRow>
        <PropRow label="Start date"><DatePicker variant="row" value={issue.start_date} onChange={(v) => set({ start_date: v })} disabled={dis} placeholder="None" /></PropRow>
        <PropRow label="Due date"><DatePicker variant="row" value={issue.due_date} onChange={(v) => set({ due_date: v })} disabled={dis} placeholder="None" overdueCheck={!['completed', 'cancelled'].includes(issue.state.category)} /></PropRow>
      </DetailsCard>
      <div className="space-y-0.5 px-1 text-xs text-zinc-500">
        <div title={fullDate(issue.created_at)}>Created {fmtDate(issue.created_at)} · {timeAgo(issue.created_at)}</div>
        <div title={fullDate(issue.updated_at)}>Updated {timeAgo(issue.updated_at)}</div>
        {issue.completed_at && <div title={fullDate(issue.completed_at)}>Resolved {fmtDate(issue.completed_at)}</div>}
      </div>
    </div>
  );
}

/** Debounced issue search used by the parent and relation pickers. */
function useIssueSearch(q: string) {
  const [debounced, setDebounced] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 200);
    return () => clearTimeout(t);
  }, [q]);
  return useQuery({
    queryKey: ['search', debounced],
    queryFn: () => api<{ issues: Issue[] }>(`/api/search?q=${encodeURIComponent(debounced)}`),
    enabled: debounced.trim().length > 0,
    placeholderData: (p) => p,
  }).data?.issues ?? [];
}

function IssueSearchMenu({ exclude, onPick, placeholder }: { exclude: string[]; onPick: (i: Issue) => void; placeholder?: string }) {
  const [q, setQ] = useState('');
  const results = useIssueSearch(q).filter((i) => !exclude.includes(i.id));
  return (
    <div>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder ?? 'Search by key or title…'} className="mb-1 w-full rounded-md bg-zinc-100 px-2 py-1.5 text-sm outline-none dark:bg-zinc-800" />
      <div className="max-h-64 overflow-y-auto scrollbar-thin">
        {results.map((i) => (
          <button key={i.id} onClick={() => onPick(i)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <StateIcon category={i.state.category} color={i.state.color} />
            <span className="shrink-0 text-xs text-zinc-500">{i.key}</span>
            <span className="truncate">{i.title}</span>
          </button>
        ))}
        {!results.length && <div className="px-2 py-3 text-center text-xs text-zinc-500">{q ? 'No matches' : 'Type to search'}</div>}
      </div>
    </div>
  );
}

/**
 * The issue this one belongs to. For ordinary issues that is their epic, so the field is called "Epic" and offers the
 * project's epics. A sub-task, or an issue that already hangs under a non-epic, keeps the general "Parent" field.
 */
function ParentRow({ ctx }: { ctx: Ctx }) {
  const { issue, project } = ctx;
  const { data: epics = [] } = useEpics(project.key);
  if (issue.type?.is_epic && !issue.parent) return null; // an epic has no epic
  const isSubtask = !!project.types.find((t) => t.id === issue.type_id)?.is_subtask;
  const parentIsEpic = !issue.parent || epics.some((e) => e.id === issue.parent!.id);
  const asEpic = !isSubtask && !issue.type?.is_epic && parentIsEpic;
  // A plain parent (e.g. this is a task under a sub-task): Parent stays as it is and Epic shows the one inherited
  // through it. Picking an epic there makes the epic the parent, so the issue leaves its parent; it asks first.
  const via = issue.parent && !issue.parent.is_epic && !issue.type?.is_epic ? issue.parent : null;
  return (
    <>
      <PropRow label={asEpic ? 'Epic' : 'Parent'}>
        <ParentPicker ctx={ctx} epics={asEpic ? epics : undefined} />
      </PropRow>
      {via && (
        <PropRow label="Epic">
          <InheritedEpicPicker ctx={ctx} via={via.key} disabled={isSubtask} />
        </PropRow>
      )}
    </>
  );
}

function InheritedEpicPicker({ ctx, via, disabled }: { ctx: Ctx; via: string; disabled: boolean }) {
  const { issue, project } = ctx;
  const update = useUpdateIssue();
  const qc = useQueryClient();
  const inherited = issue.inherited_epic ?? null;
  const pick = (epicId: string | null) => {
    if (epicId === (inherited?.id ?? null)) return;
    if (!confirm(epicId ? `Put ${issue.key} directly under this epic? It is taken out of ${via}.` : `Take ${issue.key} out of ${via}? It then has no epic.`)) return;
    update.mutate({ key: issue.key, patch: { parent_id: epicId } }, { onError: toastError, onSuccess: () => qc.invalidateQueries({ queryKey: ['epics'] }) });
  };
  return (
    <EpicPicker variant="row" project={project} value={inherited?.id ?? null} current={inherited ?? undefined} via={via} onChange={pick} disabled={disabled || !issue.can_edit} />
  );
}

function ParentPicker({ ctx, epics }: { ctx: Ctx; epics?: Epic[] }) {
  const { issue } = ctx;
  const update = useUpdateIssue();
  const qc = useQueryClient();
  const set = (parent_id: string | null) =>
    update.mutate({ key: issue.key, patch: { parent_id } }, { onError: toastError, onSuccess: () => qc.invalidateQueries({ queryKey: ['epics'] }) });
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const closed = (e: Epic) => e.state_category === 'completed' || e.state_category === 'cancelled';
  // Done epics only show up when searched for, so the list stays short.
  const shownEpics = (epics ?? []).filter((e) => e.id !== issue.id && (needle ? e.title.toLowerCase().includes(needle) || e.key.toLowerCase().includes(needle) : !closed(e)));
  return (
    <Popover
      width={340}
      trigger={({ toggle }) => (
        <button disabled={!issue.can_edit} onClick={toggle} className="inline-flex min-h-7 w-full items-center gap-1.5 rounded px-2 py-1 text-left text-sm hover:bg-zinc-100 disabled:pointer-events-none dark:hover:bg-zinc-800">
          {issue.parent?.is_epic ? (
            // The epic as a badge in its colour (like the rows and cards); its key is in the tooltip.
            <span
              className="inline-flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5"
              style={{ background: `${epicColor(issue.parent)}26`, boxShadow: `inset 0 0 0 1px ${epicColor(issue.parent)}40` }}
              title={`Epic: ${issue.parent.key} ${issue.parent.title}`}
            >
              <Zap className="size-3.5 shrink-0" style={{ color: epicColor(issue.parent) }} fill={epicColor(issue.parent)} />
              <span className="truncate">{issue.parent.title}</span>
            </span>
          ) : issue.parent ? (
            <>
              <span className="shrink-0 text-xs text-zinc-500">{issue.parent.key}</span>
              <span className="truncate">{issue.parent.title}</span>
            </>
          ) : (
            <span className="text-zinc-500">None</span>
          )}
        </button>
      )}
    >
      {(close) => (
        <>
          {epics ? (
            <div>
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search epics…" className="mb-1 w-full rounded-md bg-zinc-100 px-2 py-1.5 text-sm outline-none dark:bg-zinc-800" />
              <div className="max-h-64 overflow-y-auto scrollbar-thin">
                {shownEpics.map((e) => (
                  <button
                    key={e.id}
                    onClick={() => {
                      set(e.id);
                      close();
                    }}
                    title={`${e.key} ${e.title}`}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <Zap className="size-3.5 shrink-0" style={{ color: epicColor(e) }} fill={epicColor(e)} />
                    <span className={cx('truncate', closed(e) && 'text-zinc-500')}>{e.title}</span>
                    {closed(e) && <StateIcon category={e.state_category} color={e.state_color} className="ml-auto size-3.5 shrink-0" />}
                  </button>
                ))}
                {!shownEpics.length && <div className="px-2 py-2 text-xs text-zinc-400">{needle ? 'No matching epic' : 'No open epics'}</div>}
              </div>
            </div>
          ) : (
            <IssueSearchMenu
              exclude={[issue.id, ...issue.children.map((c) => c.id)]}
              onPick={(i) => {
                set(i.id);
                close();
              }}
              placeholder="Search for a parent issue…"
            />
          )}
          {issue.parent && (
            <button
              onClick={() => {
                set(null);
                close();
              }}
              className="mt-1 w-full rounded px-2 py-1.5 text-left text-sm text-red-600 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              {epics ? 'Remove from epic' : 'Remove parent'}
            </button>
          )}
        </>
      )}
    </Popover>
  );
}

// ---------- Sub-issues ----------
function SubIssues({ ctx }: { ctx: Ctx }) {
  const { issue, project, refresh, users } = ctx;
  const update = useUpdateIssue();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const children = issue.children;
  const done = children.filter((c) => ['completed', 'cancelled'].includes(c.state.category)).length;
  const inProgress = children.filter((c) => c.state.category === 'started').length;
  const box = useRef<HTMLDivElement>(null);
  useIssueAction('child', () => {
    setAdding(true);
    box.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  if (!children.length && !issue.can_edit) return null;

  const add = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const subType = project.types.find((t) => t.is_subtask);
      await api(`/api/projects/${project.key}/issues`, {
        body: { title: title.trim(), parent_id: issue.id, cycle_id: issue.cycle_id, ...(subType && !issue.type?.is_epic ? { type_id: subType.id } : {}) },
      });
      setTitle('');
      refresh();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="Sub-issues"
      count={children.length ? `${done}/${children.length}` : undefined}
      actions={
        issue.can_edit && (
          <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" /> Add
          </Button>
        )
      }
    >
      {children.length > 0 && <SegmentedProgress done={done} started={inProgress} total={children.length} />}
      <div ref={box} className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {children.map((c) => (
          <div key={c.id} className="flex items-center gap-2 px-2 py-1.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900">
            <StatePicker variant="icon" project={project} value={c.state_id} onChange={(v) => update.mutate({ key: c.key, patch: { state_id: v } }, { onError: toastError, onSettled: refresh })} disabled={!issue.can_edit} />
            <Link to={`?peek=${c.key}`} className="flex min-w-0 flex-1 items-center gap-2">
              <span className="shrink-0 text-xs text-zinc-500">{c.key}</span>
              <span className={cx('truncate', ['completed', 'cancelled'].includes(c.state.category) && 'text-zinc-400 line-through')}>{c.title}</span>
            </Link>
            {c.estimate != null && <span className="rounded bg-zinc-100 px-1.5 text-xs dark:bg-zinc-800">{estimateLabel(project.estimate_scale, c.estimate)}</span>}
            <span className="flex -space-x-1">
              {c.assignee_ids.slice(0, 2).map((a) => (
                <Avatar key={a} user={users.get(a)} size={18} />
              ))}
            </span>
          </div>
        ))}
        {adding && (
          <div className="flex items-center gap-2 px-2 py-1.5">
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') add();
                if (e.key === 'Escape') {
                  setAdding(false);
                  setTitle('');
                }
              }}
              placeholder="Sub-issue title, then Enter"
              className="flex-1 bg-transparent text-sm outline-none"
            />
            {busy && <Spinner className="size-3" />}
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Done</Button>
          </div>
        )}
        {!children.length && !adding && <div className="px-3 py-2 text-xs text-zinc-500">No sub-issues. Use “Break down” in the Claude panel to have Claude propose some.</div>}
      </div>
    </Section>
  );
}

/** Jira child-issue bar: done (green), in progress (blue), to do (grey), with a % label. */
function SegmentedProgress({ done, started, total }: { done: number; started: number; total: number }) {
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <div className="mb-2 flex items-center gap-2">
      <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800" title={`${done} done · ${started} in progress · ${total - done - started} to do`}>
        <div className="h-full bg-green-500 transition-all" style={{ width: pct(done) }} />
        <div className="h-full bg-blue-500 transition-all" style={{ width: pct(started) }} />
      </div>
      <span className="w-16 text-right text-xs font-medium text-zinc-500">{Math.round((done / total) * 100)}% done</span>
    </div>
  );
}

// ---------- Relations ----------
const LINK_LABEL = (kind: string, direction: 'in' | 'out') =>
  kind === 'blocks' ? (direction === 'out' ? 'Blocks' : 'Blocked by') : kind === 'duplicates' ? (direction === 'out' ? 'Duplicates' : 'Duplicated by') : 'Relates to';

function Relations({ ctx }: { ctx: Ctx }) {
  const { issue, refresh } = ctx;
  const [kind, setKind] = useState<'blocks' | 'blocked_by' | 'relates' | 'duplicates' | 'duplicated_by'>('relates');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useIssueAction('link', () => {
    box.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => setOpen(true), 250);
  });
  if (!issue.links.length && !issue.can_edit) return null;
  const groups = new Map<string, IssueDetail['links']>();
  for (const l of issue.links) {
    const label = LINK_LABEL(l.kind, l.direction);
    groups.set(label, [...(groups.get(label) ?? []), l]);
  }
  const add = async (target: Issue) => {
    try {
      await api(`/api/issues/${issue.key}/links`, { body: { target: target.key, kind } });
      refresh();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Section
      title="Relations"
      count={issue.links.length || undefined}
      actions={
        issue.can_edit && (
          <Popover
            width={360}
            align="end"
            open={open}
            onOpenChange={setOpen}
            trigger={({ toggle }) => (
              <Button variant="ghost" size="sm" onClick={toggle}>
                <Plus className="size-3.5" /> Add
              </Button>
            )}
          >
            {(close) => (
              <div>
                <div className="mb-1 flex gap-1 p-1">
                  {(['relates', 'blocks', 'blocked_by', 'duplicates', 'duplicated_by'] as const).map((k) => (
                    <button key={k} onClick={() => setKind(k)} className={cx('rounded px-1.5 py-0.5 text-xs', kind === k ? 'bg-brand-600 text-white' : 'bg-zinc-100 dark:bg-zinc-800')}>
                      {{ relates: 'Relates to', blocks: 'Blocks', blocked_by: 'Blocked by', duplicates: 'Duplicates', duplicated_by: 'Duplicated by' }[k]}
                    </button>
                  ))}
                </div>
                <IssueSearchMenu
                  exclude={[issue.id, ...issue.links.map((l) => l.issue.id)]}
                  onPick={(i) => {
                    add(i);
                    close();
                  }}
                />
              </div>
            )}
          </Popover>
        )
      }
    >
      <div ref={box} />
      {issue.links.length ? (
        <div className="space-y-2">
          {[...groups].map(([label, links]) => (
            <div key={label}>
              <div className="mb-1 text-xs text-zinc-500">{label}</div>
              <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                {links.map((l) => (
                  <div key={l.id} className="group flex items-center gap-2 px-2 py-1.5 text-sm">
                    <StateIcon category={l.issue.state.category} color={l.issue.state.color} />
                    <Link to={`?peek=${l.issue.key}`} className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="shrink-0 text-xs text-zinc-500">{l.issue.key}</span>
                      <span className="truncate">{l.issue.title}</span>
                    </Link>
                    {issue.can_edit && (
                      <button
                        className="hidden text-zinc-400 hover:text-red-600 group-hover:block"
                        title="Remove relation"
                        onClick={async () => {
                          try {
                            await api(`/api/issues/${issue.key}/links/${l.id}`, { method: 'DELETE' });
                            refresh();
                          } catch (e) {
                            toastError(e);
                          }
                        }}
                      >
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-zinc-500">No related issues.</div>
      )}
    </Section>
  );
}

// ---------- Attachments ----------
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function Attachments({ ctx }: { ctx: Ctx }) {
  const { issue, refresh } = ctx;
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  useIssueAction('attach', () => input.current?.click());
  if (!issue.attachments.length && !issue.can_edit) return null;

  const upload = async (files: FileList | File[]) => {
    setUploading(true);
    try {
      for (const f of Array.from(files)) await uploadAttachment(issue.key, f);
      refresh();
    } catch (e) {
      toastError(e);
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
    }
  };

  return (
    <Section
      title="Attachments"
      count={issue.attachments.length || undefined}
      actions={
        issue.can_edit && (
          <Button variant="ghost" size="sm" onClick={() => input.current?.click()} disabled={uploading}>
            {uploading ? <Spinner className="size-3" /> : <Paperclip className="size-3.5" />} Upload
          </Button>
        )
      }
    >
      <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && upload(e.target.files)} />
      {/* Dropped files are taken by the whole issue panel (see IssuePanel), not just this section. */}
      <div className="rounded-lg">
        {issue.attachments.length ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {issue.attachments.map((a) => {
              const isImg = IMAGE_MIME.test(a.mime);
              return (
                <div key={a.id} className="group relative overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
                  <a href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer" className="block">
                    {isImg ? (
                      <img src={`/api/attachments/${a.id}`} alt={a.filename} className="h-24 w-full object-cover" />
                    ) : (
                      <div className="flex h-24 items-center justify-center bg-zinc-50 dark:bg-zinc-900">
                        <Paperclip className="size-6 text-zinc-400" />
                      </div>
                    )}
                    <div className="px-2 py-1">
                      <div className="truncate text-xs font-medium">{a.filename}</div>
                      <div className="text-[11px] text-zinc-500">{fmtSize(a.size)} · {timeAgo(a.created_at)}</div>
                    </div>
                  </a>
                  {issue.can_edit && (
                    <button
                      className="absolute right-1 top-1 hidden rounded bg-white/90 p-1 text-zinc-500 shadow hover:text-red-600 group-hover:block dark:bg-zinc-900/90"
                      title="Delete attachment"
                      onClick={async () => {
                        try {
                          await api(`/api/attachments/${a.id}`, { method: 'DELETE' });
                          refresh();
                        } catch (e) {
                          toastError(e);
                        }
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <button onClick={() => input.current?.click()} className="w-full rounded-lg border border-dashed border-zinc-300 py-4 text-xs text-zinc-500 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900">
            Drop files anywhere on the issue or click to upload (max 25 MB)
          </button>
        )}
      </div>
    </Section>
  );
}

// ---------- Activity timeline ----------
const REACTIONS = ['👍', '🎉', '❤️', '👀', '🚀'];

function Timeline({ ctx }: { ctx: Ctx }) {
  const { issue } = ctx;
  const { data: items = [] } = useTimeline(issue.key);
  const { data: reactions = [] } = useQuery({
    queryKey: ['timeline', issue.key, 'reactions'],
    queryFn: () => api<{ comment_id: string; user_id: string; emoji: string }[]>(`/api/issues/${issue.key}/reactions`),
  });
  const [filter, setFilter] = useState<'all' | 'comments' | 'history' | 'runs'>('comments');
  const filtered = filter === 'all' ? items : items.filter((i) => i.item === { comments: 'comment', history: 'activity', runs: 'run' }[filter]);
  // Comments read newest-first under the composer (Jira); the full log stays chronological.
  const shown = filter === 'comments' ? [...filtered].reverse() : filtered;
  const count = (k: TimelineItem['item']) => items.filter((i) => i.item === k).length;
  const tabs = [
    { id: 'all', label: 'All', n: items.length },
    { id: 'comments', label: 'Comments', n: count('comment') },
    { id: 'history', label: 'History', n: count('activity') },
    { id: 'runs', label: 'Claude runs', n: count('run') },
  ] as const;
  return (
    <section>
      <h3 className="mb-1 text-sm font-semibold">Activity</h3>
      <div className="mb-3 flex gap-4 border-b border-zinc-200 text-[13px] dark:border-zinc-800">
        {tabs
          .filter((t) => t.id !== 'runs' || t.n > 0)
          .map((t) => (
            <button
              key={t.id}
              onClick={() => setFilter(t.id)}
              className={cx('-mb-px flex items-center gap-1.5 border-b-2 pb-1.5 pt-1 font-medium transition', filter === t.id ? 'border-brand-600 text-brand-700 dark:text-brand-500' : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200')}
            >
              {t.label}
              {t.n > 0 && <span className="rounded-full bg-zinc-100 px-1.5 text-[10px] leading-4 text-zinc-500 dark:bg-zinc-800">{t.n}</span>}
            </button>
          ))}
      </div>
      {/* On the Comments tab the composer sits above the list (newest first): keep its button clear of the latest comment. */}
      {filter === 'comments' && (
        <div className="mb-6">
          <CommentComposer ctx={ctx} />
        </div>
      )}
      <div className="space-y-3">
        {shown.map((it) =>
          it.item === 'comment' ? (
            <CommentItem key={it.id} ctx={ctx} c={it} reactions={reactions.filter((r) => r.comment_id === it.id)} />
          ) : it.item === 'run' ? (
            <RunItem key={it.id} ctx={ctx} r={it} />
          ) : (
            <ActivityItem key={it.id} ctx={ctx} a={it} />
          ),
        )}
        {!shown.length && <div className="py-2 text-xs text-zinc-500">{filter === 'comments' ? 'No comments yet.' : 'Nothing here yet.'}</div>}
      </div>
      {filter === 'all' && <CommentComposer ctx={ctx} />}
    </section>
  );
}

function ActivityItem({ ctx, a }: { ctx: Ctx; a: Activity }) {
  const { project, users } = ctx;
  const actor = a.actor_id ? users.get(a.actor_id) : undefined;
  const name = <span className="font-medium text-zinc-700 dark:text-zinc-200">{actor?.name ?? 'Someone'}</span>;
  const csv = (s: string | null) => (s ? s.split(',').filter(Boolean) : []);
  const diff = (o: string | null, n: string | null) => {
    const before = csv(o);
    const after = csv(n);
    return { added: after.filter((x) => !before.includes(x)), removed: before.filter((x) => !after.includes(x)) };
  };
  const stateName = (id: string | null) => project.states.find((s) => s.id === id)?.name ?? 'unknown';
  const B = ({ children }: { children: ReactNode }) => <span className="font-medium text-zinc-700 dark:text-zinc-200">{children}</span>;

  let text: ReactNode;
  switch (a.field) {
    case 'created':
      text = <>created the issue</>;
      break;
    case 'title':
      text = <>renamed the issue to <B>{a.new_value}</B></>;
      break;
    case 'description':
      text = <>updated the description</>;
      break;
    case 'state_id':
      text = <>changed state from <B>{stateName(a.old_value)}</B> → <B>{stateName(a.new_value)}</B></>;
      break;
    case 'priority':
      text = <>set priority to <B>{PRIORITY_LABEL[(a.new_value ?? 'none') as keyof typeof PRIORITY_LABEL]}</B></>;
      break;
    case 'type_id':
      text = <>changed type to <B>{project.types.find((t) => t.id === a.new_value)?.name ?? 'none'}</B></>;
      break;
    case 'estimate':
      text = a.new_value ? <>set estimate to <B>{estimateLabel(project.estimate_scale, Number(a.new_value))}</B></> : <>removed the estimate</>;
      break;
    case 'cycle_id':
      text = a.new_value ? <>moved to sprint <B>{project.cycles.find((c) => c.id === a.new_value)?.name ?? 'unknown'}</B></> : <>removed from sprint</>;
      break;
    case 'parent_id':
      text = a.new_value ? <>set a parent issue</> : <>removed the parent issue</>;
      break;
    case 'start_date':
      text = a.new_value ? <>set start date to <B>{fmtDate(a.new_value)}</B></> : <>removed the start date</>;
      break;
    case 'due_date':
      text = a.new_value ? <>set due date to <B>{fmtDate(a.new_value)}</B></> : <>removed the due date</>;
      break;
    case 'intake_status':
      text = <>marked the intake request <B>{a.new_value}</B></>;
      break;
    case 'assignees': {
      const { added, removed } = diff(a.old_value, a.new_value);
      const names = (ids: string[]) => ids.map((id) => users.get(id)?.name ?? 'someone').join(', ');
      text = (
        <>
          {added.length > 0 && <>assigned <B>{names(added)}</B></>}
          {added.length > 0 && removed.length > 0 && ' and '}
          {removed.length > 0 && <>unassigned <B>{names(removed)}</B></>}
        </>
      );
      break;
    }
    case 'labels': {
      const { added, removed } = diff(a.old_value, a.new_value);
      const names = (ids: string[]) => ids.map((id) => project.labels.find((l) => l.id === id)?.name ?? 'deleted label').join(', ');
      text = (
        <>
          {added.length > 0 && <>added label{added.length > 1 ? 's' : ''} <B>{names(added)}</B></>}
          {added.length > 0 && removed.length > 0 && ' and '}
          {removed.length > 0 && <>removed label{removed.length > 1 ? 's' : ''} <B>{names(removed)}</B></>}
        </>
      );
      break;
    }
    case 'color':
      text = a.new_value ? (
        <>
          changed the colour to <span className="inline-block size-2.5 rounded-sm align-middle" style={{ background: a.new_value }} />
        </>
      ) : (
        <>reset the colour</>
      );
      break;
    case 'project':
      text = <>moved the issue from <B>{a.old_value}</B> to <B>{a.new_value}</B></>;
      break;
    case 'modules':
      // Legacy module-based epics (replaced by epic-type parent issues).
      text = <>changed the epics</>;
      break;
    default:
      text = <>changed {a.field.replace(/_id$/, '').replace(/_/g, ' ')}</>;
  }
  return (
    <div className="flex items-center gap-2 pl-1 text-xs text-zinc-500">
      <Avatar user={actor} size={16} />
      <span>
        {name} {text}
      </span>
      <span className="text-zinc-400" title={new Date(a.created_at).toLocaleString()}>· {timeAgo(a.created_at)}</span>
    </div>
  );
}

function RunItem({ ctx, r }: { ctx: Ctx; r: RunSummary }) {
  const by = r.triggered_by ? ctx.users.get(r.triggered_by) : undefined;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#d97757]/30 bg-[#d97757]/[0.04] px-3 py-2 text-xs">
      <span style={{ color: CLAUDE }}>✳</span>
      <span>
        <span className="font-medium">{by?.name ?? 'Automation'}</span> started a Claude <span className="font-medium">{r.mode}</span> run
      </span>
      <RunStatusBadge status={r.status} />
      {r.cost_usd != null && <span className="text-zinc-500">${r.cost_usd.toFixed(2)}</span>}
      {r.pr_url && (
        <a href={r.pr_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-600 hover:underline">
          <GitPullRequest className="size-3" /> Pull request
        </a>
      )}
      <span className="ml-auto text-zinc-400">{timeAgo(r.created_at)}</span>
    </div>
  );
}

function CommentItem({ ctx, c, reactions }: { ctx: Ctx; c: Comment; reactions: { user_id: string; emoji: string }[] }) {
  const { users, refresh, issue } = ctx;
  const { data: me } = useMe();
  const qc = useQueryClient();
  const author = c.author_id ? users.get(c.author_id) : undefined;
  const mine = me?.user?.id === c.author_id;
  const isAdmin = me?.user?.role === 'owner' || me?.user?.role === 'admin';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.body);
  const mentionUsers = useMemo(() => [...users.values()].filter((u) => u.active && !u.is_bot), [users]);
  const isClaude = c.source === 'claude' || author?.is_bot;
  const isSystem = c.source === 'system';
  const [reactOpen, setReactOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const react = async (emoji: string) => {
    try {
      await api(`/api/comments/${c.id}/reactions`, { body: { emoji } });
      qc.invalidateQueries({ queryKey: ['timeline', issue.key, 'reactions'] });
    } catch (e) {
      toastError(e);
    }
  };
  const grouped = [...new Set(reactions.map((r) => r.emoji))].map((e) => ({ emoji: e, users: reactions.filter((r) => r.emoji === e).map((r) => r.user_id) }));

  return (
    <div className="flex gap-2.5">
      <div className="pt-0.5">
        <Avatar user={author ?? (isClaude ? { name: 'Claude', color: CLAUDE, is_bot: 1 } : null)} size={26} />
      </div>
      <div className={cx('group min-w-0 flex-1 rounded-lg border px-3 py-2', isClaude ? 'border-[#d97757]/30 bg-[#d97757]/[0.03]' : 'border-zinc-200 dark:border-zinc-800', isSystem && 'bg-zinc-50 dark:bg-zinc-900')}>
        <div className="mb-1 flex items-center gap-2 text-xs">
          <span className="font-medium">{author?.name ?? (isClaude ? 'Claude' : 'Unknown')}</span>
          {c.source !== 'web' && <span className="rounded bg-zinc-100 px-1 text-[10px] uppercase text-zinc-500 dark:bg-zinc-800">{c.source}</span>}
          <span className="text-zinc-400" title={new Date(c.created_at).toLocaleString()}>{timeAgo(c.created_at)}</span>
          {c.updated_at !== c.created_at && <span className="text-zinc-400">(edited)</span>}
          {/* Always laid out and only hidden, with a fixed row height: showing the buttons on hover must not move the text. */}
          <span className={cx('ml-auto flex h-4 items-center gap-0.5 group-hover:visible', !reactOpen && 'invisible')}>
            <Popover
              width={showAll ? 336 : 236}
              align="end"
              onOpenChange={(o) => {
                setReactOpen(o);
                if (!o) setShowAll(false);
              }}
              open={reactOpen}
              trigger={({ toggle }) => (
                <button onClick={toggle} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800" title="React">
                  <SmilePlus className="size-3.5" />
                </button>
              )}
            >
              {(close) => showAll ? (
                <EmojiPicker
                  onPick={(e) => {
                    react(e);
                    close();
                  }}
                />
              ) : (
                <div className="flex gap-1 p-1">
                  {REACTIONS.map((e) => (
                    <button
                      key={e}
                      onClick={() => {
                        react(e);
                        close();
                      }}
                      className="rounded p-1 text-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      {e}
                    </button>
                  ))}
                  <button onClick={() => setShowAll(true)} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800" title="More emoji">
                    <Plus className="size-4" />
                  </button>
                </div>
              )}
            </Popover>
            {mine && (
              <button onClick={() => setEditing(true)} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800" title="Edit">
                <Pencil className="size-3.5" />
              </button>
            )}
            {(mine || isAdmin) && (
              <button
                onClick={async () => {
                  try {
                    await api(`/api/comments/${c.id}`, { method: 'DELETE' });
                    refresh();
                  } catch (e) {
                    toastError(e);
                  }
                }}
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800"
                title="Delete"
              >
                <Trash2 className="size-3.5" />
              </button>
            )}
          </span>
        </div>
        {editing ? (
          <div className="space-y-2">
            <MarkdownEditor
              autoFocus
              value={draft}
              onChange={setDraft}
              minRows={4}
              mentionUsers={mentionUsers}
              onSubmit={async () => {
                try {
                  await api(`/api/comments/${c.id}`, { method: 'PATCH', body: { body: draft } });
                  setEditing(false);
                  refresh();
                } catch (e) {
                  toastError(e);
                }
              }}
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => { setDraft(c.body); setEditing(false); }}>Cancel</Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!draft.trim()}
                onClick={async () => {
                  try {
                    await api(`/api/comments/${c.id}`, { method: 'PATCH', body: { body: draft } });
                    setEditing(false);
                    refresh();
                  } catch (e) {
                    toastError(e);
                  }
                }}
              >
                Save
              </Button>
            </div>
          </div>
        ) : (
          <Markdown
            text={c.body}
            mentionUsers={mentionUsers}
            // Only the author may edit a comment, so only they can tick its checklist boxes.
            onChange={
              mine
                ? async (body) => {
                    try {
                      await api(`/api/comments/${c.id}`, { method: 'PATCH', body: { body } });
                    } catch (e) {
                      toastError(e);
                    } finally {
                      refresh();
                    }
                  }
                : undefined
            }
          />
        )}
        {grouped.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {grouped.map((g) => (
              <button
                key={g.emoji}
                onClick={() => react(g.emoji)}
                title={g.users.map((u) => users.get(u)?.name).join(', ')}
                className={cx('inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs', g.users.includes(me?.user?.id ?? '') ? 'border-brand-500 bg-brand-50 dark:bg-brand-600/20' : 'border-zinc-200 dark:border-zinc-700')}
              >
                {g.emoji} {g.users.length}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Comment composer; `@` offers the active people of the workspace (handle = email local part). */
function CommentComposer({ ctx }: { ctx: Ctx }) {
  const { issue, users, refresh } = ctx;
  const { data: me } = useMe();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const mentionUsers = useMemo(() => [...users.values()].filter((u) => u.active && !u.is_bot), [users]);

  const submit = async () => {
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api(`/api/issues/${issue.key}/comments`, { body: { body } });
      setBody('');
      refresh();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 flex gap-2.5">
      <div className="pt-1">
        <Avatar user={me?.user} size={26} />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <MarkdownEditor value={body} onChange={setBody} onSubmit={submit} minRows={3} mentionUsers={mentionUsers} placeholder="Leave a comment… @ to mention, : for emoji" />
        <div className="flex justify-end">
          <Button size="sm" variant="primary" disabled={!body.trim() || busy} onClick={submit}>
            {busy && <Spinner className="size-3" />} Comment <kbd className="text-[10px] opacity-70">⌘↵</kbd>
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------- Time tracking ----------
/** Parse "1h 30m", "1.5h", "90m" or "90" (minutes). */
export function parseDuration(s: string): number | null {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  let total = 0;
  let matched = false;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(d|h|m)/g)) {
    matched = true;
    const n = Number(m[1]);
    total += m[2] === 'd' ? n * 8 * 60 : m[2] === 'h' ? n * 60 : n;
  }
  return matched && total > 0 ? Math.round(total) : null;
}
export const fmtMinutes = (m: number) => {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h ? `${h}h${mm ? ` ${mm}m` : ''}` : `${mm}m`;
};

function TimeTracking({ ctx }: { ctx: Ctx }) {
  const { issue, users } = ctx;
  const { data: me } = useMe();
  const qc = useQueryClient();
  const key = ['timeline', issue.key, 'worklogs'];
  const { data: logs = [] } = useQuery({
    queryKey: key,
    queryFn: () => api<{ id: string; user_id: string; minutes: number; note: string; logged_on: string }[]>(`/api/issues/${issue.key}/worklogs`),
  });
  const [open, setOpen] = useState(false);
  const [dur, setDur] = useState('');
  const [note, setNote] = useState('');
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const total = logs.reduce((a, l) => a + l.minutes, 0);
  const minutes = parseDuration(dur);

  const add = async () => {
    if (!minutes) return toastError('Enter a duration like 1h 30m');
    try {
      await api(`/api/issues/${issue.key}/worklogs`, { body: { minutes, note, logged_on: day } });
      setDur('');
      setNote('');
      setOpen(false);
      qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="mb-1.5 flex items-center gap-2">
        <Clock className="size-4 text-zinc-400" />
        <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Time tracking</span>
        <span className="ml-auto text-sm font-medium">{fmtMinutes(total)}</span>
      </div>
      {logs.length > 0 && (
        <div className="mb-2 max-h-48 space-y-1 overflow-y-auto scrollbar-thin">
          {logs.map((l) => (
            <div key={l.id} className="group flex items-center gap-2 text-xs">
              <Avatar user={users.get(l.user_id)} size={16} />
              <span className="font-medium">{fmtMinutes(l.minutes)}</span>
              <span className="truncate text-zinc-500">{l.note}</span>
              <span className="ml-auto shrink-0 text-zinc-400">{fmtDate(l.logged_on)}</span>
              {(l.user_id === me?.user?.id || me?.user?.role === 'owner' || me?.user?.role === 'admin') && (
                <button
                  className="hidden text-zinc-400 hover:text-red-600 group-hover:block"
                  onClick={async () => {
                    try {
                      await api(`/api/worklogs/${l.id}`, { method: 'DELETE' });
                      qc.invalidateQueries({ queryKey: key });
                    } catch (e) {
                      toastError(e);
                    }
                  }}
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {issue.can_edit &&
        (open ? (
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              <input autoFocus value={dur} onChange={(e) => setDur(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="1h 30m" className="w-24 rounded-md border border-zinc-200 bg-transparent px-2 py-1 text-sm outline-none focus:border-brand-500 dark:border-zinc-700" />
              <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="flex-1 rounded-md border border-zinc-200 bg-transparent px-2 py-1 text-sm dark:border-zinc-700" />
            </div>
            <input value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="What did you work on? (optional)" className="w-full rounded-md border border-zinc-200 bg-transparent px-2 py-1 text-sm outline-none focus:border-brand-500 dark:border-zinc-700" />
            <div className="flex items-center justify-end gap-2">
              {dur && <span className="mr-auto text-xs text-zinc-500">{minutes ? fmtMinutes(minutes) : 'Invalid duration'}</span>}
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button size="sm" variant="primary" onClick={add} disabled={!minutes}>Log time</Button>
            </div>
          </div>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
            <Plus className="size-3.5" /> Log time
          </Button>
        ))}
    </div>
  );
}
