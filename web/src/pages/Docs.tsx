import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ChevronDown, ChevronRight, FileText, Link2, Lock, MoreHorizontal, Plus, Trash2, Unlock, Eye, Pencil, Columns2 } from '../icons';
import { api, useMe, useProject, useUserMap, type Page } from '../api';
import { EmojiButton, insertAtCaret, useEmojiAutocomplete } from '../components/emoji';
import { Button, Empty, Markdown, MenuItem, Modal, Popover, Spinner, Toggle, cx, timeAgo, toast, toastError } from '../ui';

export function PagesPage() {
  const { key, pageId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: project } = useProject(key);
  const [showArchived, setShowArchived] = useState(false);
  const { data: pages = [], isLoading } = useQuery({ queryKey: ['pages', key], queryFn: () => api<Page[]>(`/api/projects/${key}/pages`), enabled: !!key });
  const canEdit = project?.my_role === 'admin' || project?.my_role === 'member';

  const create = async (parent_id: string | null = null) => {
    try {
      const pg = await api<Page>(`/api/projects/${key}/pages`, { body: { title: 'Untitled', parent_id } });
      qc.invalidateQueries({ queryKey: ['pages', key] });
      nav(`/p/${key}/pages/${pg.id}`);
    } catch (e) {
      toastError(e);
    }
  };

  const visible = pages.filter((p) => showArchived || !p.archived);
  const children = useMemo(() => {
    const m = new Map<string | null, Page[]>();
    const ids = new Set(visible.map((p) => p.id));
    for (const p of visible) {
      const parent = p.parent_id && ids.has(p.parent_id) ? p.parent_id : null;
      m.set(parent, [...(m.get(parent) ?? []), p]);
    }
    return m;
  }, [visible]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <FileText className="size-4 text-zinc-500" />
        <span className="font-medium">Pages</span>
        <span className="text-sm text-zinc-500">{project?.name}</span>
        {canEdit && (
          <Button size="sm" variant="primary" className="ml-auto" onClick={() => create()}>
            <Plus className="size-3.5" /> New page
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-200 dark:border-zinc-800">
          <div className="flex-1 overflow-y-auto p-2 scrollbar-thin">
            {isLoading ? (
              <div className="flex justify-center py-6">
                <Spinner />
              </div>
            ) : (
              (children.get(null) ?? []).map((p) => <TreeNode key={p.id} page={p} children={children} activeId={pageId} projectKey={key!} depth={0} onAddChild={canEdit ? create : undefined} />)
            )}
            {!isLoading && !visible.length && <div className="px-2 py-3 text-xs text-zinc-500">No pages yet.</div>}
          </div>
          <div className="border-t border-zinc-200 px-3 py-2 dark:border-zinc-800">
            <Toggle checked={showArchived} onChange={setShowArchived} label={<span className="text-xs text-zinc-500">Show archived</span>} />
          </div>
        </aside>
        <div className="min-w-0 flex-1 overflow-y-auto">
          {pageId ? (
            <PageEditor key={pageId} pageId={pageId} projectKey={key!} canEdit={canEdit} />
          ) : (
            <Empty icon={<FileText className="size-10" />} title="Project pages">
              Write specs, runbooks, meeting notes and decisions in markdown, right next to your issues. Mention issue keys like {key}-12 to link them.
              {canEdit && (
                <div className="mt-4">
                  <Button variant="primary" onClick={() => create()}>
                    <Plus className="size-4" /> Create the first page
                  </Button>
                </div>
              )}
            </Empty>
          )}
        </div>
      </div>
    </div>
  );
}

function TreeNode({ page, children, activeId, projectKey, depth, onAddChild }: { page: Page; children: Map<string | null, Page[]>; activeId?: string; projectKey: string; depth: number; onAddChild?: (parent: string) => void }) {
  const nav = useNavigate();
  const kids = children.get(page.id) ?? [];
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div
        className={cx('group flex items-center gap-1 rounded-md py-1 pr-1 text-sm', activeId === page.id ? 'bg-zinc-200/80 font-medium dark:bg-zinc-800' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/60', !!page.archived && 'opacity-60')}
        style={{ paddingLeft: 4 + depth * 14 }}
      >
        <button onClick={() => setOpen(!open)} className={cx('rounded p-0.5 text-zinc-400', !kids.length && 'invisible')}>
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
        <button onClick={() => nav(`/p/${projectKey}/pages/${page.id}`)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <FileText className="size-3.5 shrink-0 text-zinc-400" />
          <span className="truncate">{page.title || 'Untitled'}</span>
          {!!page.is_private && <Lock className="size-3 shrink-0 text-zinc-400" />}
          {!!page.archived && <Archive className="size-3 shrink-0 text-zinc-400" />}
        </button>
        {onAddChild && (
          <button onClick={() => onAddChild(page.id)} className="invisible rounded p-0.5 text-zinc-400 hover:bg-zinc-200 group-hover:visible dark:hover:bg-zinc-700" title="Add sub-page">
            <Plus className="size-3.5" />
          </button>
        )}
      </div>
      {open && kids.map((k) => <TreeNode key={k.id} page={k} children={children} activeId={activeId} projectKey={projectKey} depth={depth + 1} onAddChild={onAddChild} />)}
    </div>
  );
}

type Mode = 'edit' | 'split' | 'preview';

function PageEditor({ pageId, projectKey, canEdit }: { pageId: string; projectKey: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const users = useUserMap();
  const { data: me } = useMe();
  const { data: page, isLoading, error } = useQuery({ queryKey: ['page', pageId], queryFn: () => api<Page>(`/api/pages/${pageId}`) });
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const emoji = useEmojiAutocomplete(bodyRef, body, setBody);
  const [mode, setMode] = useState<Mode>(() => {
    try {
      return (localStorage.getItem('tl-page-mode') as Mode) || 'split';
    } catch {
      return 'split';
    }
  });
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving'>('saved');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const loaded = useRef(false);
  const [, tick] = useState(0);

  useEffect(() => {
    if (page && !loaded.current) {
      setTitle(page.title);
      setBody(page.body ?? '');
      setSavedAt(page.updated_at);
      loaded.current = true;
    }
  }, [page]);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('tl-page-mode', mode);
    } catch {}
  }, [mode]);

  const patch = async (p: Partial<Page>) => {
    setSaveState('saving');
    try {
      const updated = await api<Page>(`/api/pages/${pageId}`, { method: 'PATCH', body: p });
      setSaveState('saved');
      setSavedAt(updated.updated_at);
      qc.invalidateQueries({ queryKey: ['pages', projectKey] });
      qc.setQueryData(['page', pageId], updated);
    } catch (e) {
      setSaveState('dirty');
      toastError(e);
    }
  };

  // Debounced autosave of title/body.
  useEffect(() => {
    if (!loaded.current || !page) return;
    if (title === page.title && body === (page.body ?? '')) return;
    setSaveState('dirty');
    const t = setTimeout(() => patch({ title, body }), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, body]);

  if (isLoading)
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  if (error || !page) return <div className="p-8 text-sm text-zinc-500">{(error as Error)?.message ?? 'Page not found'}</div>;

  const isOwner = page.owner_id === me?.user?.id;
  const editable = canEdit && !page.archived;
  const effectiveMode: Mode = editable ? mode : 'preview';
  const updatedBy = page.updated_by ? users.get(page.updated_by)?.name : null;

  return (
    <div className="w-full px-6 py-6 lg:px-8">
      <div className="mb-4 flex items-center gap-2 text-xs text-zinc-500">
        {!!page.is_private && (
          <span className="flex items-center gap-1">
            <Lock className="size-3" /> Private
          </span>
        )}
        {!!page.archived && (
          <span className="flex items-center gap-1">
            <Archive className="size-3" /> Archived
          </span>
        )}
        <span>
          {saveState === 'saving' ? 'Saving…' : saveState === 'dirty' ? 'Unsaved changes' : savedAt ? `Saved · ${timeAgo(savedAt)}` : ''}
          {updatedBy && saveState === 'saved' ? ` by ${updatedBy}` : ''}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {editable && effectiveMode !== 'preview' && <EmojiButton align="end" className="size-7" onPick={(e) => insertAtCaret(bodyRef.current, body, e, setBody)} />}
          {editable && (
            <div className="flex rounded-md bg-zinc-100 p-0.5 dark:bg-zinc-800">
              {(
                [
                  ['edit', <Pencil key="e" className="size-3.5" />],
                  ['split', <Columns2 key="s" className="size-3.5" />],
                  ['preview', <Eye key="p" className="size-3.5" />],
                ] as [Mode, React.ReactNode][]
              ).map(([m, icon]) => (
                <button key={m} title={m} onClick={() => setMode(m)} className={cx('rounded px-1.5 py-1', mode === m && 'bg-white shadow-sm dark:bg-zinc-700')}>
                  {icon}
                </button>
              ))}
            </div>
          )}
          <Popover align="end" width={220} trigger={({ toggle }) => (
            <button onClick={toggle} className="rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <MoreHorizontal className="size-4" />
            </button>
          )}>
            {(close) => (
              <>
                <MenuItem
                  icon={<Link2 className="size-4" />}
                  onClick={() => {
                    navigator.clipboard.writeText(location.origin + `/p/${projectKey}/pages/${pageId}`).then(() => toast('Link copied'));
                    close();
                  }}
                >
                  Copy link
                </MenuItem>
                {isOwner && (
                  <MenuItem
                    icon={page.is_private ? <Unlock className="size-4" /> : <Lock className="size-4" />}
                    onClick={() => {
                      patch({ is_private: !page.is_private } as any).then(() => qc.invalidateQueries({ queryKey: ['page', pageId] }));
                      close();
                    }}
                  >
                    {page.is_private ? 'Make public' : 'Make private'}
                  </MenuItem>
                )}
                {canEdit && (
                  <MenuItem
                    icon={<Archive className="size-4" />}
                    onClick={() => {
                      patch({ archived: !page.archived } as any);
                      close();
                    }}
                  >
                    {page.archived ? 'Restore' : 'Archive'}
                  </MenuItem>
                )}
                {canEdit && (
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
        </div>
      </div>

      {editable ? (
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Untitled" className="mb-4 w-full bg-transparent text-3xl font-semibold outline-none placeholder:text-zinc-300" />
      ) : (
        <h1 className="mb-4 text-3xl font-semibold">{page.title || 'Untitled'}</h1>
      )}

      <div className={cx('grid gap-6', effectiveMode === 'split' && 'lg:grid-cols-2')}>
        {effectiveMode !== 'preview' && (
          <div className="relative">
          {emoji.popup}
          <textarea
            ref={bodyRef}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              emoji.onInput(e.target.value, e.target.selectionStart);
            }}
            onBlur={emoji.close}
            onKeyDown={(e) => {
              if (emoji.onKeyDown(e)) return;
              if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                e.preventDefault();
                patch({ title, body });
              }
            }}
            placeholder="Write in markdown… headings, lists, tables, code blocks, - [ ] checklists"
            className="min-h-[60vh] w-full resize-none rounded-lg border border-zinc-200 bg-transparent p-4 font-mono text-[13px] leading-6 outline-none focus:border-brand-500 dark:border-zinc-800"
          />
          </div>
        )}
        {effectiveMode !== 'edit' && <div className={cx(effectiveMode === 'split' && 'rounded-lg border border-dashed border-zinc-200 p-4 dark:border-zinc-800')}>{body.trim() ? <Markdown text={body} /> : <p className="text-sm italic text-zinc-400">Empty page</p>}</div>}
      </div>

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete page" width={440}>
        <div className="space-y-4 p-4 text-sm">
          <p>
            Delete <b>{page.title || 'Untitled'}</b> and all of its sub-pages? This cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                try {
                  await api(`/api/pages/${pageId}`, { method: 'DELETE' });
                  qc.invalidateQueries({ queryKey: ['pages', projectKey] });
                  nav(`/p/${projectKey}/pages`);
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              Delete
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
