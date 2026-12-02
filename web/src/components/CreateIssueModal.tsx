import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { api, useProject, useProjects, type Issue, type Project } from '../api';
import { Button, MarkdownEditor, Modal, Popover, SelectMenu, Spinner, Toggle, toast, toastError } from '../ui';
import { AssigneePicker, CyclePicker, DatePicker, EpicPicker, EstimatePicker, LabelPicker, PriorityPicker, StatePicker, TypePicker } from './properties';

export interface IssueDefaults {
  projectKey?: string;
  state_id?: string;
  cycle_id?: string | null;
  parent_id?: string | null;
  type_id?: string | null;
  assignee_ids?: string[];
  label_ids?: string[];
  priority?: Issue['priority'];
  due_date?: string | null;
  start_date?: string | null;
}

let opener: (d: IssueDefaults) => void = () => {};
/** Open the global "new issue" modal from anywhere (keyboard shortcut C, buttons, board columns). */
export const openCreateIssue = (d: IssueDefaults = {}) => opener(d);

const blank = { title: '', description: '', priority: 'medium' as Issue['priority'], assignee_ids: [] as string[], label_ids: [] as string[], estimate: null as number | null, type_id: null as string | null, state_id: '', cycle_id: null as string | null, parent_id: null as string | null, due_date: null as string | null, start_date: null as string | null };

export function CreateIssueHost({ currentProjectKey }: { currentProjectKey?: string }) {
  const [open, setOpen] = useState(false);
  const [projectKey, setProjectKey] = useState<string | undefined>();
  const [form, setForm] = useState(blank);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const { data: projects = [] } = useProjects();
  const { data: project } = useProject(projectKey);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const nav = useNavigate();

  useEffect(() => {
    opener = (d) => {
      const canWrite = (p?: Project) => !!p && !p.archived && !!p.my_role && p.my_role !== 'viewer';
      // Issues can't live on an aggregated board (e.g. COM): fall back to its first writable source project.
      const resolve = (key?: string) => {
        const p = projects.find((x) => x.key === key);
        if (!p?.source_project_ids) return key;
        return projects.find((x) => p.source_project_ids!.includes(x.id) && canWrite(x))?.key;
      };
      const key = resolve(d.projectKey) ?? resolve(currentProjectKey) ?? projects.find((p) => canWrite(p) && !p.source_project_ids)?.key;
      setProjectKey(key);
      setError(null);
      setForm({ ...blank, ...Object.fromEntries(Object.entries(d).filter(([k, v]) => k !== 'projectKey' && v !== undefined)) } as typeof blank);
      setOpen(true);
    };
  }, [currentProjectKey, projects]);

  const set = <K extends keyof typeof blank>(k: K, v: (typeof blank)[K]) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!projectKey || !form.title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const body: any = { ...form };
      if (!body.state_id) delete body.state_id;
      if (body.type_id === null) delete body.type_id;
      const issue = await api<Issue>(`/api/projects/${projectKey}/issues`, { body });
      qc.invalidateQueries({ queryKey: ['issues'] });
      qc.invalidateQueries({ queryKey: ['issue'] });
      toast(`Created ${issue.key}`);
      if (more) setForm((f) => ({ ...f, title: '', description: '' }));
      else {
        setOpen(false);
        nav({ search: `?peek=${issue.key}` }, { replace: false });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  /** Let Claude turn a rough note (the current title + description) into a structured issue. */
  const draft = async () => {
    if (!projectKey) return;
    const text = [form.title, form.description].filter(Boolean).join('\n\n');
    if (text.trim().length < 3) return toastError('Write a rough note in the title or description first');
    setDrafting(true);
    try {
      const d = await api(`/api/projects/${projectKey}/ai/draft`, { body: { text } });
      setForm((f) => ({ ...f, title: d.title, description: d.description, priority: d.priority, estimate: d.estimate ?? f.estimate, type_id: d.type_id ?? f.type_id, label_ids: [...new Set([...f.label_ids, ...d.label_ids])] }));
    } catch (e) {
      toastError(e);
    } finally {
      setDrafting(false);
    }
  };

  const writable = projects.filter((p) => !p.archived && !p.source_project_ids && p.my_role && p.my_role !== 'viewer');
  // A mis-click outside the modal must not throw away what was typed: once there is content, only Cancel closes it.
  const dirty = !!(form.title.trim() || form.description.trim());
  return (
    <Modal open={open} onClose={() => setOpen(false)} width={760} dismissable={!dirty}>
      <div className="space-y-3 p-4">
        <div className="flex items-center gap-2 text-sm">
          <Popover trigger={({ toggle }) => (
            <button onClick={toggle} className="rounded border border-zinc-200 px-2 py-0.5 text-xs font-medium dark:border-zinc-700">
              {projectKey ?? 'Select project'}
            </button>
          )}>
            {(close) => (
              <SelectMenu
                options={writable.map((p) => ({ value: p.key, label: p.name, hint: p.key }))}
                value={projectKey ?? null}
                onChange={(k) => {
                  setProjectKey(k);
                  setForm((f) => ({ ...blank, title: f.title, description: f.description, priority: f.priority }));
                  close();
                }}
              />
            )}
          </Popover>
          <span className="text-zinc-400">›</span>
          <span className="text-zinc-500">New issue</span>
        </div>
        <input
          autoFocus
          value={form.title}
          onChange={(e) => set('title', e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && submit()}
          placeholder="Issue title"
          className="w-full bg-transparent text-lg font-medium outline-none placeholder:text-zinc-400"
        />
        <MarkdownEditor value={form.description} onChange={(v) => set('description', v)} onSubmit={submit} placeholder="Add a description… (or jot rough notes and click “Draft with Claude”)" minRows={10} />
        {project && (
          <div className="flex flex-wrap items-center gap-1.5">
            <StatePicker project={project} value={form.state_id || project.states.find((s) => s.category === 'backlog')?.id || project.states[0]?.id} onChange={(v) => set('state_id', v)} />
            <PriorityPicker value={form.priority} onChange={(v) => set('priority', v)} />
            <AssigneePicker project={project} value={form.assignee_ids} onChange={(v) => set('assignee_ids', v)} />
            <LabelPicker project={project} value={form.label_ids} onChange={(v) => set('label_ids', v)} />
            <TypePicker project={project} value={form.type_id} onChange={(v) => set('type_id', v)} />
            <EstimatePicker project={project} value={form.estimate} onChange={(v) => set('estimate', v)} />
            <CyclePicker project={project} value={form.cycle_id} onChange={(v) => set('cycle_id', v)} />
            <EpicPicker project={project} value={form.parent_id} onChange={(v) => set('parent_id', v)} />
            <DatePicker value={form.start_date} onChange={(v) => set('start_date', v)} placeholder="Start date" />
            <DatePicker value={form.due_date} onChange={(v) => set('due_date', v)} placeholder="Due date" />
          </div>
        )}
      </div>
      {error && <div className="mx-4 mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">Could not create the issue: {error}</div>}
      <div className="flex items-center gap-3 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <Button variant="ghost" onClick={draft} disabled={drafting || !projectKey}>
          {drafting ? <Spinner /> : <Sparkles className="size-4 text-[#d97757]" />} Draft with Claude
        </Button>
        <div className="ml-auto flex items-center gap-3">
          <Toggle checked={more} onChange={setMore} label={<span className="text-xs text-zinc-500">Create more</span>} />
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={busy || !form.title.trim() || !projectKey}>
            {busy && <Spinner className="size-3" />} Create issue <kbd className="text-[10px] opacity-70">⌘↵</kbd>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
