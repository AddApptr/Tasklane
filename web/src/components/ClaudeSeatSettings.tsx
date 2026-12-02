// Settings → Claude seat: link your own Claude subscription (used for Claude reviews of the pull requests you open)
// and choose the model, thinking and effort those reviews use.
import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Check, ExternalLink, KeyRound, Trash2 } from '../icons';
import { api } from '../api';
import { Button, Field, Input, Spinner, cx, inputCls, timeAgo, toast, toastError } from '../ui';

interface Seat {
  enabled: boolean;
  linked: boolean;
  hint: string | null;
  created_at: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  last_error: string | null;
}
interface Prefs {
  model: string | null;
  thinking: 'adaptive' | 'off' | null;
  effort: string | null;
  defaults: { model: string };
  models: { id: string; label: string; hint: string }[];
  efforts: string[];
}

function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-8 border-b border-zinc-200 pb-8 last:mb-0 last:border-0 last:pb-0 dark:border-zinc-800">
      <div className="mb-4">
        <h2 className="text-base font-semibold">{title}</h2>
        {description && <p className="mt-1 text-sm text-zinc-500">{description}</p>}
      </div>
      {children}
    </section>
  );
}

const sel = cx(inputCls, 'py-1');

export function ClaudeSeatSettings() {
  const qc = useQueryClient();
  const { data: seat, isLoading } = useQuery({ queryKey: ['claude-seat'], queryFn: () => api<Seat>('/api/me/claude-seat') });
  const [flow, setFlow] = useState<{ session: string; url: string } | null>(null);
  const [code, setCode] = useState('');
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState<'start' | 'finish' | 'paste' | null>(null);
  const refresh = (s?: Seat) => (s ? qc.setQueryData(['claude-seat'], s) : qc.invalidateQueries({ queryKey: ['claude-seat'] }));

  if (isLoading || !seat) return <Spinner />;

  const start = async () => {
    setBusy('start');
    try {
      setFlow(await api<{ session: string; url: string }>('/api/me/claude-seat/start', { body: {} }));
      setCode('');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const finish = async () => {
    if (!flow) return;
    setBusy('finish');
    try {
      refresh(await api<Seat>('/api/me/claude-seat/finish', { body: { session: flow.session, code } }));
      setFlow(null);
      toast('Claude seat linked');
    } catch (e) {
      toastError(e);
      setFlow(null);
    } finally {
      setBusy(null);
    }
  };
  const savePasted = async () => {
    setBusy('paste');
    try {
      refresh(await api<Seat>('/api/me/claude-seat', { method: 'PUT', body: { token: paste.trim() } }));
      setPaste('');
      toast('Claude seat linked');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const unlink = async () => {
    try {
      refresh(await api<Seat>('/api/me/claude-seat', { method: 'DELETE' }));
      toast('Claude seat unlinked');
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <>
      <Section
        title="Claude seat"
        description="Claude reviews the pull requests you open (code, and whether it does what the ticket asks) on your own Claude subscription, so its usage counts towards your plan's limits like your own Claude Code sessions. Tasklane keeps the token encrypted and uses it only for runs on your behalf."
      >
        {!seat.enabled ? (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">Claude seats are not enabled on this server yet (TASKLANE_SECRET_KEY is not set).</div>
        ) : seat.linked ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                <Check className="size-4" /> Linked
              </span>
              <span className="font-mono text-xs text-zinc-500">token {seat.hint}</span>
              {seat.expires_at && <span className="text-xs text-zinc-500">expires {new Date(seat.expires_at).toLocaleDateString()}</span>}
              <span className="text-xs text-zinc-500">{seat.last_used_at ? `last used ${timeAgo(seat.last_used_at)}` : 'not used yet'}</span>
              <Button className="ml-auto" variant="ghost" size="sm" onClick={unlink}>
                <Trash2 className="size-3.5" /> Unlink
              </Button>
            </div>
            {seat.last_error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">Last review: {seat.last_error}</div>}
            <Button variant="ghost" size="sm" onClick={start} disabled={busy === 'start'}>
              {busy === 'start' ? <Spinner /> : <KeyRound className="size-3.5" />} Link again
            </Button>
          </div>
        ) : (
          !flow && (
            <div className="space-y-4">
              <Button variant="primary" onClick={start} disabled={busy === 'start'}>
                {busy === 'start' ? <Spinner /> : <Bot className="size-4" />} Link my Claude seat
              </Button>
              <details className="text-sm">
                <summary className="cursor-pointer text-zinc-500">Or paste a token you made with claude setup-token</summary>
                <div className="mt-2 flex gap-2">
                  <Input className="font-mono" type="password" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="sk-ant-oat01-…" />
                  <Button onClick={savePasted} disabled={!paste.trim() || busy === 'paste'}>
                    Save
                  </Button>
                </div>
              </details>
            </div>
          )
        )}

        {flow && (
          <ol className="mt-4 list-decimal space-y-3 rounded-lg border border-zinc-200 p-4 pl-8 text-sm dark:border-zinc-800">
            <li>
              <a className="inline-flex items-center gap-1 font-medium text-brand-600 underline" href={flow.url} target="_blank" rel="noreferrer">
                Sign in to Claude <ExternalLink className="size-3.5" />
              </a>{' '}
              with your company account and approve.
            </li>
            <li>
              Copy the code Claude shows you and paste it here:
              <div className="mt-2 flex gap-2">
                <Input autoFocus className="font-mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code" />
                <Button variant="primary" onClick={finish} disabled={code.trim().length < 4 || busy === 'finish'}>
                  {busy === 'finish' ? <Spinner /> : <Check className="size-4" />} Finish
                </Button>
                <Button variant="ghost" onClick={() => setFlow(null)}>
                  Cancel
                </Button>
              </div>
            </li>
          </ol>
        )}
      </Section>
      {seat.enabled && <ReviewPrefsSection />}
    </>
  );
}

function ReviewPrefsSection() {
  const qc = useQueryClient();
  const { data: prefs } = useQuery({ queryKey: ['claude-review-prefs'], queryFn: () => api<Prefs>('/api/me/claude-review-prefs') });
  const [f, setF] = useState({ model: '', thinking: '', effort: '' });
  useEffect(() => {
    if (prefs) setF({ model: prefs.model ?? '', thinking: prefs.thinking ?? '', effort: prefs.effort ?? '' });
  }, [prefs]);
  if (!prefs) return null;
  const defaultLabel = prefs.models.find((m) => m.id === prefs.defaults.model)?.label ?? prefs.defaults.model;
  const save = async () => {
    try {
      await api('/api/me/claude-review-prefs', { method: 'PUT', body: { model: f.model || null, thinking: f.thinking || null, effort: f.effort || null } });
      qc.invalidateQueries({ queryKey: ['claude-review-prefs'] });
      toast('Saved');
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Section title="My pull request reviews" description="How Claude reviews run on your seat. Stronger settings find more, take longer and use more of your plan's usage.">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Model">
          <select className={sel} value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })}>
            <option value="">Workspace default ({defaultLabel})</option>
            {prefs.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
                {m.hint ? ` — ${m.hint}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Thinking">
          <select className={sel} value={f.thinking} onChange={(e) => setF({ ...f, thinking: e.target.value })}>
            <option value="">Default (adaptive)</option>
            <option value="adaptive">Adaptive — thinks when it helps</option>
            <option value="off">Off — fastest</option>
          </select>
        </Field>
        <Field label="Effort">
          <select className={sel} value={f.effort} onChange={(e) => setF({ ...f, effort: e.target.value })}>
            <option value="">Model default</option>
            {prefs.efforts.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Button className="mt-4" variant="primary" onClick={save}>
        Save
      </Button>
    </Section>
  );
}
