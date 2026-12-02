import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Bot,
  Building2,
  Check,
  Copy,
  Download,
  FolderKanban,
  GitBranch,
  GripVertical,
  KeyRound,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  Shield,
  Tag,
  Trash2,
  User as UserIcon,
  Users,
  Webhook,
} from '../icons';
import { api, useForgejoRepos, useMe, useProject, useProjects, useUsers, useWorkspace, type IssueType, type Label, type ProjectDetail, type State, type StateCategory, type User } from '../api';
import { Avatar, Button, COLOR_SWATCHES, ColorPicker, Empty, Field, Input, LogoMark, Modal, Spinner, StateIcon, Textarea, Toggle, TypeIcon, cx, inputCls, timeAgo, toast, toastError } from '../ui';
import { BackgroundPicker, BoardPreview, IconPicker, ProjectIcon } from '../components/appearance';
import { ClaudeSeatSettings } from '../components/ClaudeSeatSettings';

// ---------- Shared layout ----------
function SettingsShell({ title, nav, children }: { title: ReactNode; nav: { to: string; label: string; icon: ReactNode }[]; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center border-b border-zinc-200 px-4 dark:border-zinc-800">
        <span className="font-medium">{title}</span>
      </div>
      <div className="flex min-h-0 flex-1">
        <aside className="w-52 shrink-0 space-y-0.5 overflow-y-auto border-r border-zinc-200 p-2 dark:border-zinc-800">
          {nav.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end
              className={({ isActive }) => cx('flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-zinc-100 dark:hover:bg-zinc-800', isActive && 'bg-zinc-200/80 font-medium dark:bg-zinc-800')}
            >
              <span className="text-zinc-500">{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </aside>
        <div className="min-w-0 flex-1 overflow-auto">
          {/* Tables and lists use the full column; form fields (Field labels) stay at a readable width. */}
          <div className="w-full px-6 py-6 lg:px-8 [&_label.block]:max-w-xl">{children}</div>
        </div>
      </div>
    </div>
  );
}

function Section({ title, description, children, actions }: { title: string; description?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="mb-8 border-b border-zinc-200 pb-8 last:mb-0 last:border-0 last:pb-0 dark:border-zinc-800">
      <div className="mb-4 flex items-end gap-3">
        <div className="flex-1">
          <h2 className="text-base font-semibold">{title}</h2>
          {description && <p className="mt-1 max-w-2xl text-sm leading-relaxed text-zinc-500">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function CopyBox({ value, multiline }: { value: string; multiline?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-md border border-zinc-200 bg-zinc-50 p-2 dark:border-zinc-700 dark:bg-zinc-900">
      <pre className={cx('min-w-0 flex-1 font-mono text-xs', multiline ? 'max-h-80 overflow-auto whitespace-pre' : 'truncate')}>{value}</pre>
      <button
        onClick={() =>
          navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }
        className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800"
        title="Copy"
      >
        {copied ? <Check className="size-3.5 text-green-600" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

// `inputCls` is full width. A caller's own width (`w-28`) does not reliably beat `w-full` (both are single utilities, the
// stylesheet order decides), so a sized select drops `w-full` instead and keeps its width in a flex row.
const Select = (props: React.SelectHTMLAttributes<HTMLSelectElement>) => {
  const sized = /(^|\s)w-/.test(props.className ?? '');
  return <select {...props} className={cx(sized ? inputCls.replace('w-full ', 'shrink-0 ') : inputCls, 'py-1', props.className)} />;
};

function ConfirmModal({ open, onClose, title, children, confirmLabel, onConfirm, danger = true, disabled }: { open: boolean; onClose: () => void; title: string; children: ReactNode; confirmLabel: string; onConfirm: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <Modal open={open} onClose={onClose} title={title} width={460}>
      <div className="space-y-4 p-4 text-sm">
        {children}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} disabled={disabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const isAdmin = (u?: User | null) => u?.role === 'owner' || u?.role === 'admin';

// =====================================================================
// Workspace settings
// =====================================================================
export function SettingsPage() {
  const { data: me } = useMe();
  const admin = isAdmin(me?.user);
  const nav = [
    { to: '/settings/profile', label: 'Profile', icon: <UserIcon className="size-4" /> },
    { to: '/settings/notifications', label: 'Email notifications', icon: <Mail className="size-4" /> },
    { to: '/settings/claude', label: 'Claude seat', icon: <Bot className="size-4" /> },
    { to: '/settings/projects', label: 'Projects', icon: <FolderKanban className="size-4" /> },
    ...(admin
      ? [
          { to: '/settings/members', label: 'Members', icon: <Users className="size-4" /> },
          { to: '/settings/integrations', label: 'Integrations', icon: <Webhook className="size-4" /> },
          { to: '/settings/import', label: 'Import from Jira', icon: <Download className="size-4" /> },
          { to: '/settings/workspace', label: 'Workspace', icon: <Building2 className="size-4" /> },
        ]
      : []),
  ];
  return (
    <SettingsShell title="Settings" nav={nav}>
      <Routes>
        <Route index element={<Navigate to="profile" replace />} />
        <Route path="profile" element={<ProfileSettings />} />
        <Route path="notifications" element={<EmailNotificationSettings />} />
        <Route path="claude" element={<ClaudeSeatSettings />} />
        <Route path="projects" element={<ProjectsSettings />} />
        <Route path="projects/new" element={<NewProject />} />
        {admin && <Route path="members" element={<MembersSettings />} />}
        {admin && <Route path="integrations" element={<IntegrationsSettings />} />}
        {admin && <Route path="import" element={<ImportSettings />} />}
        {admin && <Route path="workspace" element={<WorkspaceSettings />} />}
        <Route path="*" element={<div className="text-sm text-zinc-500">Not available.</div>} />
      </Routes>
    </SettingsShell>
  );
}

// ---------- Email notifications ----------
type EmailPrefsResponse = {
  available: boolean;
  configured: boolean;
  email: string;
  kinds: { id: string; label: string; hint: string }[];
  prefs: { enabled: boolean; kinds: Record<string, boolean> };
};

function EmailNotificationSettings() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['email-prefs'], queryFn: () => api<EmailPrefsResponse>('/api/me/email-prefs') });
  const [prefs, setPrefs] = useState<EmailPrefsResponse['prefs'] | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (data) setPrefs(data.prefs);
  }, [data]);
  if (!data || !prefs) return <Spinner />;

  const save = async (next: EmailPrefsResponse['prefs']) => {
    setPrefs(next);
    try {
      await api('/api/me/email-prefs', { method: 'PUT', body: next });
      qc.invalidateQueries({ queryKey: ['email-prefs'] });
      toast('Email preferences saved');
    } catch (e) {
      setPrefs(data.prefs);
      toastError(e);
    }
  };
  const test = async () => {
    setSending(true);
    try {
      const r = await api<{ to: string }>('/api/me/email-prefs/test', { method: 'POST', body: {} });
      toast(`Test email sent to ${r.to}`);
    } catch (e) {
      toastError(e);
    } finally {
      setSending(false);
    }
  };

  const sendWeekly = async () => {
    setSending(true);
    try {
      const r = await api<{ result: 'sent' | 'empty'; to: string }>('/api/me/weekly-summary/send', { method: 'POST', body: {} });
      toast(r.result === 'sent' ? `Last week's summary sent to ${r.to}` : 'Nothing to report for last week, so no email was sent');
    } catch (e) {
      toastError(e);
    } finally {
      setSending(false);
    }
  };

  if (!data.available)
    return (
      <Section title="Email notifications">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Email notifications are being rolled out gradually and aren't enabled for your account yet. You still get every notification in your Inbox.
        </p>
      </Section>
    );

  return (
    <Section
      title="Email notifications"
      description={
        <>
          Choose which notifications are also sent to <span className="font-medium text-zinc-700 dark:text-zinc-300">{data.email}</span>. Everything still shows up in your Inbox either way. You never get email about your own actions.
        </>
      }
      actions={
        <Button onClick={test} disabled={sending || !data.configured}>
          {sending ? 'Sending…' : 'Send test email'}
        </Button>
      }
    >
      {!data.configured && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300">
          The email relay isn't configured on this server, so nothing will be sent yet.
        </div>
      )}
      <div className="space-y-4">
        <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
          <Toggle checked={prefs.enabled} onChange={(v) => save({ ...prefs, enabled: v })} label={<span className="font-medium">Send me email notifications</span>} />
        </div>
        <div className={cx('divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800', !prefs.enabled && 'pointer-events-none opacity-50')}>
          {data.kinds.map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-4 p-3">
              <div>
                <div className="text-sm font-medium">{k.label}</div>
                <div className="text-xs text-zinc-500">{k.hint}</div>
              </div>
              {k.id === 'weekly' && (
                <Button size="sm" className="ml-auto shrink-0" onClick={sendWeekly} disabled={sending || !data.configured}>
                  Send me last week's
                </Button>
              )}
              <Toggle checked={!!prefs.kinds[k.id]} onChange={(v) => save({ ...prefs, kinds: { ...prefs.kinds, [k.id]: v } })} />
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}

// ---------- Profile ----------
function ProfileSettings() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const user = me?.user;
  const [name, setName] = useState('');
  const [color, setColor] = useState('#6366f1');
  const [slack, setSlack] = useState('');
  const [pw, setPw] = useState({ current: '', next: '' });
  useEffect(() => {
    if (user) {
      setName(user.name);
      setColor(user.color);
      setSlack(user.slack_user_id ?? '');
    }
  }, [user]);
  if (!user) return null;
  const authCfg = me?.auth;

  const save = async () => {
    try {
      await api('/api/me', { method: 'PATCH', body: { name, color, slack_user_id: slack.trim() || null } });
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['users'] });
      toast('Profile saved');
    } catch (e) {
      toastError(e);
    }
  };
  const changePw = async () => {
    try {
      await api('/api/me', { method: 'PATCH', body: { currentPassword: pw.current, newPassword: pw.next } });
      setPw({ current: '', next: '' });
      toast('Password changed');
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <>
      <Section title="Profile">
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Avatar user={{ ...user, name: name || user.name, color }} size={44} />
            <div className="text-sm">
              <div className="font-medium">{user.email}</div>
              <div className="capitalize text-zinc-500">{user.role}</div>
            </div>
          </div>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          {/* Not a Field: the swatch is inline, so label and swatch share one row, centred on each other. */}
          <div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">Avatar color</span>
              <ColorPicker value={color} onChange={setColor} />
            </div>
            {user.avatar_url && <p className="mt-2 text-xs text-zinc-500">Your Google profile photo is shown instead; the color is the fallback.</p>}
          </div>
          <Field label="Slack member ID" hint="Optional. Tasklane links Slack users by email automatically; set this if your Slack email differs (Slack profile → ⋯ → Copy member ID).">
            <Input value={slack} onChange={(e) => setSlack(e.target.value)} placeholder="U0123ABCD" />
          </Field>
          <Button variant="primary" onClick={save}>
            Save profile
          </Button>
        </div>
      </Section>
      {authCfg?.password === false ? (
        <Section title="Sign-in">
          <p className="text-sm text-zinc-600 dark:text-zinc-400">You sign in with your Google account ({user.email}). Password sign-in is disabled for this workspace.</p>
        </Section>
      ) : (
      <Section title="Password">
        <div className="space-y-3">
          <Field label="Current password">
            <Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </Field>
          <Field label="New password" hint="At least 8 characters">
            <Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          </Field>
          <Button onClick={changePw} disabled={!pw.current || pw.next.length < 8}>
            Change password
          </Button>
        </div>
      </Section>
      )}
      <ApiTokens />
    </>
  );
}

function ApiTokens() {
  const qc = useQueryClient();
  const { data: tokens = [] } = useQuery({ queryKey: ['tokens'], queryFn: () => api<{ id: string; name: string; prefix: string; kind: string; expires_at: string | null; last_used_at: string | null; created_at: string }[]>('/api/me/tokens') });
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<string | null>(null);
  const create = async () => {
    try {
      const t = await api<{ token: string }>('/api/me/tokens', { body: { name: name || 'API token' } });
      setFresh(t.token);
      setName('');
      qc.invalidateQueries({ queryKey: ['tokens'] });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Section title="API tokens" description="Personal tokens for the REST API, scripts, CI and the Tasklane MCP server (Claude Code / Claude Desktop), plus connectors you approved in claude.ai. Tokens act as you; revoke a connector to disconnect it.">
      <div className="flex max-w-xl gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Token name, e.g. Claude Code laptop" />
        <Button variant="primary" onClick={create}>
          <KeyRound className="size-4" /> Create
        </Button>
      </div>
      {fresh && (
        <div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          <p className="font-medium">Copy your token now — it won't be shown again.</p>
          <CopyBox value={fresh} />
          <p className="text-xs text-zinc-600 dark:text-zinc-400">Connect Claude Code to Tasklane:</p>
          <CopyBox value={`claude mcp add tasklane --env TASKLANE_URL=${location.origin} --env TASKLANE_TOKEN=${fresh} -- node /path/to/tasklane/mcp/server.ts`} />
          <Button size="sm" variant="ghost" onClick={() => setFresh(null)}>
            Done
          </Button>
        </div>
      )}
      <div className="mt-3 divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {tokens.map((t) => (
          <div key={t.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <KeyRound className="size-4 text-zinc-400" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {t.name}
                {t.kind === 'oauth' && <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 text-xs font-normal text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">connector</span>}
              </div>
              <div className="text-xs text-zinc-500">
                <code>{t.prefix}…</code> · created {timeAgo(t.created_at)} · {t.last_used_at ? `last used ${timeAgo(t.last_used_at)}` : 'never used'}
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setRevoke(t.id)}>
              Revoke
            </Button>
          </div>
        ))}
        {!tokens.length && <div className="px-3 py-3 text-sm text-zinc-500">No tokens yet.</div>}
      </div>
      <ConfirmModal
        open={!!revoke}
        onClose={() => setRevoke(null)}
        title="Revoke token"
        confirmLabel="Revoke"
        onConfirm={async () => {
          try {
            await api(`/api/me/tokens/${revoke}`, { method: 'DELETE' });
            qc.invalidateQueries({ queryKey: ['tokens'] });
          } catch (e) {
            toastError(e);
          }
          setRevoke(null);
        }}
      >
        Anything using this token will stop working immediately.
      </ConfirmModal>
    </Section>
  );
}

// ---------- Members ----------
const ROLE_MATRIX: [string, boolean, boolean, boolean, boolean][] = [
  ['See all public projects', true, true, true, false],
  ['Create projects', true, true, true, false],
  ['Admin of every project', true, true, false, false],
  ['Invite & manage members', true, true, false, false],
  ['Workspace settings & integrations', true, true, false, false],
  ['Manage owners', true, false, false, false],
];

function MembersSettings() {
  const { data: me } = useMe();
  const { data: users = [] } = useUsers();
  const { data: projects = [] } = useProjects();
  const qc = useQueryClient();
  const { data: invites = [] } = useQuery({ queryKey: ['invites'], queryFn: () => api<{ id: string; email: string; role: string; expires_at: string; created_at: string }[]>('/api/invites') });
  const [inv, setInv] = useState({ email: '', role: 'member', project_ids: [] as string[] });
  const [link, setLink] = useState<{ title: string; url: string } | null>(null);
  const humans = users.filter((u) => !u.is_bot);
  const owner = me?.user?.role === 'owner';

  const patchUser = async (id: string, body: Record<string, any>) => {
    try {
      await api(`/api/users/${id}`, { method: 'PATCH', body });
      qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e) {
      toastError(e);
    }
  };
  const invite = async () => {
    try {
      const r = await api<{ url: string }>('/api/invites', { body: inv });
      setLink({ title: `Invite link for ${inv.email}`, url: r.url });
      setInv({ email: '', role: 'member', project_ids: [] });
      qc.invalidateQueries({ queryKey: ['invites'] });
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <>
      <Section
        title="Invite people"
        description={
          me?.auth?.google && me.auth.domains.length
            ? `Anyone with a ${me.auth.domains.map((d) => '@' + d).join(' / ')} Google account can sign in directly and joins as a member. Invite links are for people outside the domain (guests) or to pre-assign a role and projects. Links expire after 14 days.`
            : 'No email server needed: Tasklane gives you an invite link to share (Slack DM, chat, email). Links expire after 14 days.'
        }
      >
        <div className="grid max-w-2xl grid-cols-[1fr_140px_auto] gap-2">
          <Input type="email" placeholder="name@company.com" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} />
          <Select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
            <option value="guest">Guest</option>
          </Select>
          <Button variant="primary" onClick={invite} disabled={!inv.email}>
            <Plus className="size-4" /> Invite
          </Button>
        </div>
        {inv.role === 'guest' && (
          <div className="mt-2 rounded-lg border border-zinc-200 p-2 text-sm dark:border-zinc-800">
            <div className="mb-1 text-xs text-zinc-500">Guests only see projects they're added to:</div>
            <div className="flex flex-wrap gap-2">
              {projects.map((p) => (
                <label key={p.id} className="flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={inv.project_ids.includes(p.id)}
                    onChange={(e) => setInv({ ...inv, project_ids: e.target.checked ? [...inv.project_ids, p.id] : inv.project_ids.filter((x) => x !== p.id) })}
                  />
                  {p.key}
                </label>
              ))}
            </div>
          </div>
        )}
        {!!invites.length && (
          <div className="mt-3 divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
            {invites.map((i) => (
              <div key={i.id} className="flex items-center gap-3 px-3 py-2">
                <span className="flex-1">{i.email}</span>
                <span className="text-xs capitalize text-zinc-500">{i.role}</span>
                <span className="text-xs text-zinc-500">pending · sent {timeAgo(i.created_at)}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await api(`/api/invites/${i.id}`, { method: 'DELETE' }).catch(toastError);
                    qc.invalidateQueries({ queryKey: ['invites'] });
                  }}
                >
                  Revoke
                </Button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title={`Members (${humans.filter((u) => u.active).length})`}>
        <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {humans.map((u) => {
            const placeholder = !u.active && u.email.endsWith('@jira.invalid');
            const editable = owner || (u.role !== 'owner' && u.id !== me?.user?.id);
            return (
              <div key={u.id} className={cx('flex items-center gap-3 px-3 py-2 text-sm', !u.active && 'opacity-60')}>
                <Avatar user={u} size={24} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">
                    {u.name} {u.id === me?.user?.id && <span className="text-xs font-normal text-zinc-500">(you)</span>}
                  </div>
                  <div className="truncate text-xs text-zinc-500">
                    {u.email}
                    {!u.active && (placeholder ? ' · imported from Jira' : ' · deactivated')}
                  </div>
                </div>
                <Select className="w-28" value={u.role} disabled={!editable} onChange={(e) => patchUser(u.id, { role: e.target.value })}>
                  {owner && <option value="owner">Owner</option>}
                  {(!owner && u.role === 'owner') && <option value="owner">Owner</option>}
                  <option value="admin">Admin</option>
                  <option value="member">Member</option>
                  <option value="guest">Guest</option>
                </Select>
                {editable && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Generate a one-time link to set a password"
                      onClick={async () => {
                        try {
                          const r = await api<{ url: string }>(`/api/users/${u.id}/reset-link`, { body: {} });
                          setLink({ title: `Password link for ${u.name}`, url: r.url });
                        } catch (e) {
                          toastError(e);
                        }
                      }}
                    >
                      {u.active ? 'Reset password' : 'Activation link'}
                    </Button>
                    {u.active ? (
                      <Button size="sm" variant="ghost" onClick={() => patchUser(u.id, { active: false })}>
                        Deactivate
                      </Button>
                    ) : (
                      !placeholder && (
                        <Button size="sm" variant="ghost" onClick={() => patchUser(u.id, { active: true })}>
                          Reactivate
                        </Button>
                      )
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-zinc-500">People imported from Jira appear as inactive placeholders. Invite the same email (or send an activation link) and they keep all their history.</p>
      </Section>

      <Section title="Roles & permissions">
        <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-xs text-zinc-500 dark:bg-zinc-900/60">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Workspace role</th>
                {['Owner', 'Admin', 'Member', 'Guest'].map((r) => (
                  <th key={r} className="px-3 py-2 font-medium">
                    {r}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {ROLE_MATRIX.map(([label, ...vals]) => (
                <tr key={label}>
                  <td className="px-3 py-1.5">{label}</td>
                  {vals.map((v, i) => (
                    <td key={i} className="px-3 py-1.5 text-center">
                      {v ? <Check className="mx-auto size-4 text-green-600" /> : <span className="text-zinc-300">—</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-zinc-600 dark:text-zinc-400">
          <li>
            <b>Project admin</b>: project settings, members, workflow states, types, integrations; delete any issue.
          </li>
          <li>
            <b>Project member</b>: create and edit issues, sprints, epics, pages; run Claude (unless restricted to admins).
          </li>
          <li>
            <b>Project viewer</b>: read, comment, and file requests into Intake.
          </li>
          <li>Public projects give every workspace member (not guests) the member role automatically; private projects require explicit membership.</li>
        </ul>
      </Section>

      <Modal open={!!link} onClose={() => setLink(null)} title={link?.title} width={560}>
        <div className="space-y-3 p-4 text-sm">
          <p>Share this link privately. It can be used once.</p>
          {link && <CopyBox value={link.url} />}
          <div className="flex justify-end">
            <Button onClick={() => setLink(null)}>Done</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

// ---------- Projects ----------
function ProjectsSettings() {
  const { data: projects = [] } = useProjects();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const setArchived = async (key: string, archived: boolean) => {
    try {
      await api(`/api/projects/${key}`, { method: 'PATCH', body: { archived } });
      qc.invalidateQueries({ queryKey: ['projects'] });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Section
      title="Projects"
      actions={
        me?.user?.role !== 'guest' && (
          <Button variant="primary" size="sm" onClick={() => nav('/settings/projects/new')}>
            <Plus className="size-3.5" /> New project
          </Button>
        )
      }
    >
      <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {projects.map((p) => (
          <div key={p.id} className={cx('flex items-center gap-3 px-3 py-2 text-sm', !!p.archived && 'opacity-60')}>
            <ProjectIcon project={p} size={24} />
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {p.name} <span className="text-xs font-normal text-zinc-500">{p.key}</span>
              </div>
              <div className="text-xs text-zinc-500">
                {p.open_count ?? 0} open · {p.is_private ? 'private' : 'public'} · your role: {p.my_role}
                {!!p.archived && ' · archived'}
              </div>
            </div>
            {p.my_role === 'admin' && (
              <>
                <Button size="sm" variant="ghost" onClick={() => nav(`/p/${p.key}/settings`)}>
                  Settings
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setArchived(p.key, !p.archived)}>
                  <Archive className="size-3.5" /> {p.archived ? 'Unarchive' : 'Archive'}
                </Button>
              </>
            )}
          </div>
        ))}
        {!projects.length && <div className="px-3 py-3 text-sm text-zinc-500">No projects yet.</div>}
      </div>
    </Section>
  );
}

function NewProject() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', key: '', description: '', is_private: false, color: COLOR_SWATCHES[10] });
  const [keyTouched, setKeyTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const derive = (name: string) => {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const k = words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? '').slice(0, 4);
    return k.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10);
  };
  const submit = async () => {
    setBusy(true);
    try {
      const p = await api<{ key: string }>('/api/projects', { body: form });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      nav(`/p/${p.key}/issues`);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="New project" description="Projects get a default workflow (Backlog → To Do → In Progress → In Review → Done / Cancelled) and issue types you can customise later.">
      <div className="space-y-4">
        <Field label="Name">
          <Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, key: keyTouched ? form.key : derive(e.target.value) })} placeholder="Demand Side Platform" />
        </Field>
        <Field label="Key" hint="2–10 letters/digits, used in issue IDs like DSP-42">
          <Input
            value={form.key}
            onChange={(e) => {
              setKeyTouched(true);
              setForm({ ...form, key: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) });
            }}
            className="w-40 font-mono uppercase"
          />
        </Field>
        <Field label="Description">
          <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="min-h-16 font-sans" />
        </Field>
        <Field label="Color">
          <ColorPicker value={form.color} onChange={(c) => setForm({ ...form, color: c })} />
        </Field>
        <Toggle checked={form.is_private} onChange={(v) => setForm({ ...form, is_private: v })} label="Private — only invited project members can see it" />
        <div className="flex gap-2">
          <Button variant="primary" onClick={submit} disabled={busy || !form.name || form.key.length < 2}>
            {busy && <Spinner className="size-3" />} Create project
          </Button>
          <Button variant="ghost" onClick={() => nav(-1)}>
            Cancel
          </Button>
        </div>
      </div>
    </Section>
  );
}

// ---------- Integrations ----------
function slackManifest(origin: string, host: string) {
  return `display_information:
  name: Tasklane
  description: Issues, sprints and Claude runs from Tasklane
  background_color: "#4f46e5"
features:
  bot_user:
    display_name: Tasklane
    always_online: true
  slash_commands:
    - command: /tasklane
      url: ${origin}/api/slack/commands
      description: Create, find and update Tasklane issues
      usage_hint: create KEY <text> | KEY-12 | mine | run KEY-12
      should_escape: false
  unfurl_domains:
    - ${host}
oauth_config:
  scopes:
    bot:
      - commands
      - chat:write
      - chat:write.public
      - users:read
      - users:read.email
      - links:read
      - links:write
      - app_mentions:read
      - im:write
settings:
  event_subscriptions:
    request_url: ${origin}/api/slack/events
    bot_events:
      - app_mention
      - link_shared
  interactivity:
    is_enabled: true
    request_url: ${origin}/api/slack/interactivity
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
`;
}

function SecretField({ label, configured, value, onChange, placeholder, hint }: { label: string; configured: boolean; value: string; onChange: (v: string) => void; placeholder?: string; hint?: ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <Input type="password" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} placeholder={configured ? '•••••••• configured — enter a new value to replace' : placeholder} />
        {configured && <Check className="size-4 shrink-0 text-green-600" />}
      </div>
    </Field>
  );
}

function IntegrationsSettings() {
  const { data: ws } = useWorkspace();
  const qc = useQueryClient();
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => {
    if (ws) setF((x) => ({ slack_default_channel: ws.slack.defaultChannel ?? '', claude_model: ws.claude.model ?? 'claude-opus-5-5', bitbucket_email: ws.git.bitbucketEmail ?? '', ...x }));
  }, [ws]);
  if (!ws) return <Spinner />;

  const save = async (keys: string[]) => {
    const body: Record<string, string | null> = {};
    for (const k of keys) if (f[k] !== undefined && (f[k] !== '' || !k.match(/token|secret|key|password/))) body[k] = f[k] === '' ? null : f[k];
    try {
      await api('/api/workspace', { method: 'PATCH', body });
      setF((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !k.match(/token|secret|api_key/))));
      qc.invalidateQueries({ queryKey: ['workspace'] });
      toast('Saved');
    } catch (e) {
      toastError(e);
    }
  };
  const clear = async (keys: string[]) => {
    try {
      await api('/api/workspace', { method: 'PATCH', body: Object.fromEntries(keys.map((k) => [k, null])) });
      qc.invalidateQueries({ queryKey: ['workspace'] });
      toast('Removed');
    } catch (e) {
      toastError(e);
    }
  };
  const origin = location.origin;
  return (
    <>
      <Section title="Slack" description="Notifications to project channels, DMs to assignees, /tasklane slash command, @Tasklane mentions, link unfurls and buttons to assign or run Claude.">
        <details className="mb-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm dark:border-zinc-800 dark:bg-zinc-900/40">
          <summary className="cursor-pointer font-medium">Setup steps</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-zinc-600 dark:text-zinc-400">
            <li>
              Go to <a className="text-brand-600 underline" href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noreferrer">api.slack.com/apps</a> → Create New App → From a manifest, and paste the manifest below.
            </li>
            <li>Install the app to your workspace.</li>
            <li>Copy the <b>Bot User OAuth Token</b> (xoxb-…) and the <b>Signing Secret</b> (Basic Information) into the fields below.</li>
            <li>In each project's settings → Slack, set a channel ID (invite @Tasklane to it) or an incoming-webhook URL.</li>
            <li>Tasklane must be reachable from the internet at {origin} for slash commands and events.</li>
          </ol>
          <div className="mt-3">
            <CopyBox multiline value={slackManifest(origin, location.host)} />
          </div>
        </details>
        <div className="space-y-3">
          <SecretField label="Bot token" configured={ws.slack.botTokenConfigured} value={f.slack_bot_token ?? ''} onChange={set('slack_bot_token')} placeholder="xoxb-…" />
          <SecretField label="Signing secret" configured={ws.slack.signingSecretConfigured} value={f.slack_signing_secret ?? ''} onChange={set('slack_signing_secret')} />
          <Field label="Default channel ID" hint="Optional fallback channel">
            <Input value={f.slack_default_channel ?? ''} onChange={(e) => set('slack_default_channel')(e.target.value)} placeholder="C0123ABCD" />
          </Field>
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => save(['slack_bot_token', 'slack_signing_secret', 'slack_default_channel'])}>
              Save Slack settings
            </Button>
            {(ws.slack.botTokenConfigured || ws.slack.signingSecretConfigured) && (
              <Button variant="ghost" onClick={() => clear(['slack_bot_token', 'slack_signing_secret'])}>
                Disconnect
              </Button>
            )}
          </div>
        </div>
      </Section>

      <Section title="Claude" description="Powers AI drafting, refine/breakdown/estimate/summarize, and Claude execution runs that implement issues and open pull requests. An ANTHROPIC_API_KEY environment variable takes precedence.">
        <div className="space-y-3">
          <SecretField label="Anthropic API key" configured={ws.claude.apiKeyConfigured} value={f.anthropic_api_key ?? ''} onChange={set('anthropic_api_key')} placeholder="sk-ant-…" hint={<a className="text-brand-600 underline" href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">Create a key</a>} />
          <Field label="Model" hint="Used for AI assist and execution runs">
            <Input value={f.claude_model ?? ''} onChange={(e) => set('claude_model')(e.target.value)} placeholder="claude-opus-5-5" />
          </Field>
          <Button variant="primary" onClick={() => save(['anthropic_api_key', 'claude_model'])}>
            <Bot className="size-4" /> Save Claude settings
          </Button>
        </div>
      </Section>

      <Section title="Git hosting" description="Lets Claude runs clone private HTTPS repositories, push branches and open pull requests. SSH remotes use the container's SSH keys for git; the token is still needed to open PRs.">
        <div className="space-y-3">
          <SecretField label="GitHub token" configured={ws.git.githubTokenConfigured} value={f.github_token ?? ''} onChange={set('github_token')} placeholder="github_pat_…" hint="Fine-grained token with Contents and Pull requests read/write" />
          <Field label="Bitbucket account email">
            <Input value={f.bitbucket_email ?? ''} onChange={(e) => set('bitbucket_email')(e.target.value)} placeholder="you@company.com" />
          </Field>
          <SecretField
            label="Bitbucket API token"
            configured={ws.git.bitbucketConfigured}
            value={f.bitbucket_api_token ?? ''}
            onChange={set('bitbucket_api_token')}
            hint={
              <>
                Atlassian API token with repository read/write and pull request write scopes (app passwords are retired).{' '}
                <a className="text-brand-600 underline" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">
                  Create one
                </a>
              </>
            }
          />
          <Button variant="primary" onClick={() => save(['github_token', 'bitbucket_email', 'bitbucket_api_token'])}>
            <GitBranch className="size-4" /> Save git settings
          </Button>
        </div>
      </Section>

      <ForgejoSection ws={ws} f={f} set={set} save={save} />

      <WebhooksSection />
    </>
  );
}

function ForgejoSection({ ws, f, set, save }: { ws: any; f: Record<string, string>; set: (k: string) => (v: string) => void; save: (keys: string[]) => Promise<void> }) {
  const fj = ws.forgejo;
  const { data: status, refetch } = useQuery({
    queryKey: ['forgejo-status'],
    queryFn: () => api<any>('/api/forgejo/status'),
    refetchInterval: (q) => (q.state.data?.sync?.running ? 2000 : false),
  });
  const sync = async () => {
    try {
      await api('/api/forgejo/sync', { body: {} });
      toast('Sync started');
      refetch();
    } catch (e) {
      toastError(e);
    }
  };
  const s = status?.sync;
  const env = (fromEnv: boolean) => (fromEnv ? 'Set by an environment variable on the server' : undefined);
  return (
    <Section
      title="Forgejo"
      description="Links branches, commits and pull requests to issues by key (CORE-977 in a branch name, commit message or PR title), moves issues when their pull request opens, merges or closes (per project: Project settings → Forgejo), and lets people create a feature branch from an issue."
    >
      <details className="mb-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm dark:border-zinc-800 dark:bg-zinc-900/40">
        <summary className="cursor-pointer font-medium">Setup steps</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-zinc-600 dark:text-zinc-400">
          <li>Create a bot user on Forgejo with <b>Write</b> access to the repositories (code, pull requests, issues; not admin) and a token with scopes <code>write:repository, write:issue, read:organization, read:user</code>.</li>
          <li>Enter the Forgejo URL as Tasklane reaches it (e.g. <code>http://forgejo:3000</code> on the same Docker network), the token, and a random webhook secret below.</li>
          <li>
            Forgejo → Site administration → Integrations → <b>System webhooks</b> → Add webhook (Forgejo): target URL <code>{'<Tasklane URL as Forgejo reaches it>'}/api/webhooks/forgejo</code>, POST, <code>application/json</code>, the same secret, events <b>Create, Delete, Push, Pull request, Pull request synchronized</b>. The host must be in Forgejo's <code>[webhook] ALLOWED_HOST_LIST</code>.
          </li>
          <li>Press <b>Sync now</b> once to pick up existing branches, commits and pull requests. A sync also runs every 6 hours to catch missed deliveries.</li>
        </ol>
      </details>
      <div className="space-y-3">
        <Field label="Forgejo URL" hint={env(fj.urlFromEnv)}>
          <Input value={f.forgejo_url ?? fj.url ?? ''} onChange={(e) => set('forgejo_url')(e.target.value)} placeholder="http://forgejo:3000" disabled={fj.urlFromEnv} />
        </Field>
        <SecretField label="Bot token" configured={fj.tokenConfigured} value={f.forgejo_token ?? ''} onChange={set('forgejo_token')} hint={env(fj.tokenFromEnv)} />
        <SecretField label="Webhook secret" configured={fj.webhookSecretConfigured} value={f.forgejo_webhook_secret ?? ''} onChange={set('forgejo_webhook_secret')} hint={env(fj.webhookSecretFromEnv)} />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => save(['forgejo_url', 'forgejo_token', 'forgejo_webhook_secret'])}>
            <GitBranch className="size-4" /> Save Forgejo settings
          </Button>
          <Button onClick={sync} disabled={!status?.configured || s?.running}>
            {s?.running ? <Spinner /> : <RefreshCw className="size-4" />} Sync now
          </Button>
        </div>
        {status && (
          <div className="rounded-lg border border-zinc-200 p-3 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
            <div>
              {status.repos} repositories · {status.links} linked branches, commits and pull requests ·{' '}
              {s?.running ? `syncing ${s.repos_done}/${s.repos_total}${s.current ? ` (${s.current})` : ''}…` : s?.last_sync ? `last sync ${timeAgo(s.last_sync)}` : 'never synced'}
            </div>
            {!status.webhook_secret_configured && <div className="mt-1 text-amber-600">No webhook secret: live updates from Forgejo are refused until one is set.</div>}
            {s?.error && <div className="mt-1 text-red-600">Sync failed: {s.error}</div>}
            {s?.errors?.length > 0 && (
              <details className="mt-1">
                <summary className="cursor-pointer text-red-600">{s.errors.length} repositories failed</summary>
                <ul className="mt-1 list-disc pl-4">
                  {s.errors.map((e: string) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

function WebhooksSection() {
  const qc = useQueryClient();
  const { data: projects = [] } = useProjects();
  const { data: hooks = [] } = useQuery({ queryKey: ['webhooks'], queryFn: () => api<{ id: string; url: string; events: string[]; project_id: string | null; active: number; last_status: number | null; last_error: string | null }[]>('/api/webhooks') });
  const [url, setUrl] = useState('');
  const [project, setProject] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [del, setDel] = useState<string | null>(null);
  const create = async () => {
    try {
      const r = await api<{ secret: string }>('/api/webhooks', { body: { url, project_id: project || null } });
      setSecret(r.secret);
      setUrl('');
      qc.invalidateQueries({ queryKey: ['webhooks'] });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Section
      title="Outgoing webhooks"
      description={
        <>
          POSTs JSON for issue, comment, sprint and Claude events. Verify with header <code>X-Tasklane-Signature: sha256=HMAC_SHA256(secret, raw body)</code>; the event name is in <code>X-Tasklane-Event</code>.
        </>
      }
    >
      <div className="grid max-w-2xl grid-cols-[1fr_160px_auto] gap-2">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/tasklane" />
        <Select value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.key}
            </option>
          ))}
        </Select>
        <Button variant="primary" onClick={create} disabled={!url}>
          Add
        </Button>
      </div>
      {secret && (
        <div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          <p className="font-medium">Signing secret — copy it now, it won't be shown again.</p>
          <CopyBox value={secret} />
          <Button size="sm" variant="ghost" onClick={() => setSecret(null)}>
            Done
          </Button>
        </div>
      )}
      <div className="mt-3 divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {hooks.map((h) => (
          <div key={h.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <Webhook className="size-4 text-zinc-400" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-xs">{h.url}</div>
              <div className="text-xs text-zinc-500">
                {h.project_id ? (projects.find((p) => p.id === h.project_id)?.key ?? 'project') : 'all projects'} · {h.events.join(', ')} ·{' '}
                {h.last_error ? <span className="text-red-600">error: {h.last_error}</span> : h.last_status ? `last ${h.last_status}` : 'not delivered yet'}
              </div>
            </div>
            <Toggle
              checked={!!h.active}
              onChange={async (v) => {
                await api(`/api/webhooks/${h.id}`, { method: 'PATCH', body: { active: v } }).catch(toastError);
                qc.invalidateQueries({ queryKey: ['webhooks'] });
              }}
            />
            <button onClick={() => setDel(h.id)} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800">
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        {!hooks.length && <div className="px-3 py-3 text-sm text-zinc-500">No webhooks.</div>}
      </div>
      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        title="Delete webhook"
        confirmLabel="Delete"
        onConfirm={async () => {
          await api(`/api/webhooks/${del}`, { method: 'DELETE' }).catch(toastError);
          qc.invalidateQueries({ queryKey: ['webhooks'] });
          setDel(null);
        }}
      >
        Deliveries to this URL stop immediately.
      </ConfirmModal>
    </Section>
  );
}

// ---------- Jira import ----------
interface ImportJob {
  id: string;
  source: string;
  status: string;
  progress: string;
  log?: string;
  created_at: string;
  finished_at: string | null;
}

function ImportSettings() {
  const qc = useQueryClient();
  const [cred, setCred] = useState({ site: '', email: '', apiToken: '' });
  const [jiraProjects, setJiraProjects] = useState<{ key: string; name: string }[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [includeDone, setIncludeDone] = useState(true);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const { data: jobs = [] } = useQuery({ queryKey: ['import-jobs'], queryFn: () => api<ImportJob[]>('/api/import/jobs') });
  const { data: job } = useQuery({
    queryKey: ['import-job', jobId],
    queryFn: () => api<ImportJob>(`/api/import/jobs/${jobId}`),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data && ['succeeded', 'failed'].includes(q.state.data.status) ? false : 2000),
  });
  useEffect(() => {
    if (job && ['succeeded', 'failed'].includes(job.status)) {
      qc.invalidateQueries({ queryKey: ['import-jobs'] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['users'] });
    }
  }, [job?.status, qc]);

  const connect = async () => {
    setBusy(true);
    try {
      const list = await api<{ key: string; name: string }[]>('/api/import/jira/projects', { body: cred });
      setJiraProjects(list);
      setPicked(list.map((p) => p.key));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const start = async () => {
    setBusy(true);
    try {
      const r = await api<{ jobId: string }>('/api/import/jira', { body: { ...cred, projectKeys: picked, includeDone } });
      setJobId(r.jobId);
      qc.invalidateQueries({ queryKey: ['import-jobs'] });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Section title="Import from Jira Cloud" description="Brings over projects, workflow statuses, issue types, epics and sub-tasks, labels and components, sprints, story points, links, comments and people. Re-running only imports new issues.">
        <div className="space-y-3">
          <Field label="Jira site" hint="e.g. yourcompany or https://yourcompany.atlassian.net">
            <Input value={cred.site} onChange={(e) => setCred({ ...cred, site: e.target.value })} placeholder="your-site" />
          </Field>
          <Field label="Atlassian account email">
            <Input type="email" value={cred.email} onChange={(e) => setCred({ ...cred, email: e.target.value })} />
          </Field>
          <Field
            label="API token"
            hint={
              <>
                <a className="text-brand-600 underline" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">
                  Create an API token
                </a>{' '}
                — used only for this import, never stored.
              </>
            }
          >
            <Input type="password" autoComplete="off" value={cred.apiToken} onChange={(e) => setCred({ ...cred, apiToken: e.target.value })} />
          </Field>
          <Button onClick={connect} disabled={busy || !cred.site || !cred.email || !cred.apiToken}>
            {busy && !jiraProjects && <Spinner className="size-3" />} Connect
          </Button>
        </div>
        {jiraProjects && (
          <div className="mt-5 space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex items-center text-sm font-medium">
              Projects to import
              <button className="ml-auto text-xs text-brand-600" onClick={() => setPicked(picked.length === jiraProjects.length ? [] : jiraProjects.map((p) => p.key))}>
                {picked.length === jiraProjects.length ? 'Select none' : 'Select all'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {jiraProjects.map((p) => (
                <label key={p.key} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={picked.includes(p.key)} onChange={(e) => setPicked(e.target.checked ? [...picked, p.key] : picked.filter((k) => k !== p.key))} />
                  <span className="font-mono text-xs text-zinc-500">{p.key}</span> {p.name}
                </label>
              ))}
            </div>
            <Toggle checked={includeDone} onChange={setIncludeDone} label="Include done issues" />
            <Button variant="primary" onClick={start} disabled={busy || !picked.length || (!!job && !['succeeded', 'failed'].includes(job.status))}>
              <Download className="size-4" /> Import {picked.length} project{picked.length === 1 ? '' : 's'}
            </Button>
          </div>
        )}
        {job && <JobView job={job} />}
        <p className="mt-3 text-xs text-zinc-500">Imported people become inactive placeholder users. When you invite the same email address from Members, they claim their history. You can also run imports from the CLI: <code>npm run import:jira -- --site … --projects CORE,DSP</code>.</p>
      </Section>
      <Section title="Import history">
        <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {jobs.map((j) => (
            <button key={j.id} onClick={() => setJobId(j.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900">
              <JobStatus status={j.status} />
              <span className="min-w-0 flex-1 truncate">{j.source}</span>
              <span className="text-xs text-zinc-500">{j.progress}</span>
              <span className="text-xs text-zinc-400">{timeAgo(j.created_at)}</span>
            </button>
          ))}
          {!jobs.length && <div className="px-3 py-3 text-sm text-zinc-500">No imports yet.</div>}
        </div>
      </Section>
    </>
  );
}

function JobStatus({ status }: { status: string }) {
  const cls = { queued: 'bg-zinc-100 text-zinc-700', running: 'bg-amber-100 text-amber-800', succeeded: 'bg-green-100 text-green-800', failed: 'bg-red-100 text-red-800' }[status] ?? 'bg-zinc-100';
  return <span className={cx('rounded-full px-2 py-0.5 text-xs font-medium capitalize dark:bg-opacity-20', cls)}>{status}</span>;
}

function JobView({ job }: { job: ImportJob }) {
  const lines = (job.log ?? '').trim().split('\n').filter(Boolean);
  return (
    <div className="mt-4 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="mb-2 flex items-center gap-2 text-sm">
        <JobStatus status={job.status} />
        {['queued', 'running'].includes(job.status) && <Spinner className="size-3" />}
        <span className="text-zinc-600 dark:text-zinc-400">{job.progress}</span>
      </div>
      <pre className="max-h-72 overflow-auto rounded bg-zinc-950 p-2 font-mono text-[11px] leading-5 text-zinc-200">{lines.slice(-200).join('\n') || 'Waiting…'}</pre>
    </div>
  );
}

// ---------- Workspace ----------
function WorkspaceLogoField({ logoUrl }: { logoUrl: string | null }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      qc.invalidateQueries({ queryKey: ['workspace'] });
      toast(msg);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Field label="Logo" hint="Shown at the top of the sidebar and as the browser tab icon. A square PNG, JPEG, GIF or WebP image works best (max 2 MB).">
      <div className="flex items-center gap-3">
        {logoUrl ? (
          <img src={logoUrl} alt="Workspace logo" className="size-12 rounded-lg border border-zinc-200 object-contain dark:border-zinc-700" />
        ) : (
          <LogoMark className="size-12" />
        )}
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            const form = new FormData();
            form.append('file', file);
            run(() => api('/api/workspace/logo', { form }), 'Logo updated');
          }}
        />
        <Button disabled={busy} onClick={() => input.current?.click()}>
          {logoUrl ? 'Replace image' : 'Upload image'}
        </Button>
        {logoUrl && (
          <Button disabled={busy} onClick={() => run(() => api('/api/workspace/logo', { method: 'DELETE' }), 'Logo removed')}>
            Remove
          </Button>
        )}
      </div>
    </Field>
  );
}

function WorkspaceSettings() {
  const { data: ws } = useWorkspace();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  useEffect(() => {
    if (ws) setName(ws.name);
  }, [ws]);
  return (
    <Section title="Workspace">
      <div className="space-y-3">
        <Field label="Workspace name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <WorkspaceLogoField logoUrl={ws?.logoUrl ?? null} />
        <Button
          variant="primary"
          disabled={!name.trim()}
          onClick={async () => {
            try {
              await api('/api/workspace', { method: 'PATCH', body: { name } });
              qc.invalidateQueries({ queryKey: ['workspace'] });
              qc.invalidateQueries({ queryKey: ['home'] });
              toast('Saved');
            } catch (e) {
              toastError(e);
            }
          }}
        >
          Save
        </Button>
      </div>
    </Section>
  );
}

// =====================================================================
// Project settings
// =====================================================================
export function ProjectSettingsPage() {
  const { key } = useParams();
  const { data: project, isLoading } = useProject(key);
  const base = `/p/${key}/settings`;
  if (isLoading)
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  if (!project) return <div className="p-8 text-sm text-zinc-500">Project not found</div>;
  if (project.my_role !== 'admin') return <Empty icon={<Shield className="size-10" />} title="Project admins only">Ask a project admin to change these settings.</Empty>;
  const nav = [
    { to: base, label: 'General', icon: <FolderKanban className="size-4" /> },
    { to: `${base}/members`, label: 'Members', icon: <Users className="size-4" /> },
    { to: `${base}/states`, label: 'Workflow states', icon: <StateIcon category="started" color="currentColor" /> },
    { to: `${base}/types`, label: 'Issue types', icon: <TypeIcon type={{ icon: 'task', color: 'currentColor' }} /> },
    { to: `${base}/labels`, label: 'Labels', icon: <Tag className="size-4" /> },
    { to: `${base}/slack`, label: 'Slack', icon: <MessageSquare className="size-4" /> },
    { to: `${base}/claude`, label: 'Claude', icon: <Bot className="size-4" /> },
    { to: `${base}/forgejo`, label: 'Forgejo', icon: <GitBranch className="size-4" /> },
  ];
  return (
    <SettingsShell
      title={
        <span className="flex items-center gap-2">
          <ProjectIcon project={project} size={20} />
          {project.name} settings
        </span>
      }
      nav={nav}
    >
      <Routes>
        <Route index element={<ProjectGeneral project={project} />} />
        <Route path="members" element={<ProjectMembers project={project} />} />
        <Route path="states" element={<ProjectStates project={project} />} />
        <Route path="types" element={<ProjectTypes project={project} />} />
        <Route path="labels" element={<ProjectLabels project={project} />} />
        <Route path="slack" element={<ProjectSlack project={project} />} />
        <Route path="claude" element={<ProjectClaude project={project} />} />
        <Route path="forgejo" element={<ProjectForgejo project={project} />} />
      </Routes>
    </SettingsShell>
  );
}

function useProjectPatch(project: ProjectDetail) {
  const qc = useQueryClient();
  return async (body: Record<string, any>, msg = 'Saved') => {
    try {
      await api(`/api/projects/${project.key}`, { method: 'PATCH', body });
      await Promise.all([qc.invalidateQueries({ queryKey: ['project', project.key] }), qc.invalidateQueries({ queryKey: ['projects'] })]);
      toast(msg);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };
}

function useSub(project: ProjectDetail, path: 'states' | 'types' | 'labels') {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['project', project.key] });
  return {
    create: async (body: any) => {
      try {
        await api(`/api/projects/${project.key}/${path}`, { body });
        refresh();
      } catch (e) {
        toastError(e);
      }
    },
    update: async (id: string, body: any) => {
      try {
        await api(`/api/projects/${project.key}/${path}/${id}`, { method: 'PATCH', body });
        refresh();
      } catch (e) {
        toastError(e);
      }
    },
    remove: async (id: string, query = '') => {
      try {
        await api(`/api/projects/${project.key}/${path}/${id}${query}`, { method: 'DELETE' });
        refresh();
        return true;
      } catch (e) {
        toastError(e);
        return false;
      }
    },
  };
}

/** Jira-style project avatar + board background, with a live preview. Saves immediately. */
function AppearanceSection({ project }: { project: ProjectDetail }) {
  const patch = useProjectPatch(project);
  const [icon, setIcon] = useState<string | null>(project.icon);
  const [bg, setBg] = useState<string | null>(project.background);
  const [color, setColor] = useState(project.color);
  useEffect(() => {
    setIcon(project.icon);
    setBg(project.background);
    setColor(project.color);
  }, [project.icon, project.background, project.color]);
  const save = async (body: { icon?: string | null; background?: string | null; color?: string }, msg: string) => {
    if (body.icon !== undefined) setIcon(body.icon);
    if (body.background !== undefined) setBg(body.background);
    if (body.color !== undefined) setColor(body.color);
    if (!(await patch(body, msg))) {
      setIcon(project.icon);
      setBg(project.background);
      setColor(project.color);
    }
  };
  return (
    <Section title="Appearance" description="Give the board its own icon and background. The icon shows in the sidebar, breadcrumbs and on issues; the background sits behind the board columns.">
      <div className="grid gap-6 md:grid-cols-[auto_1fr]">
        <div className="flex flex-col items-center gap-3">
          <IconPicker project={project} value={icon} color={color} onChange={(v) => save({ icon: v }, v ? 'Icon updated' : 'Icon reset')} />
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            Colour <ColorPicker value={color} onChange={(c) => save({ color: c }, 'Colour updated')} />
          </div>
        </div>
        <div className="space-y-3">
          <BackgroundPicker projectKey={project.key} value={bg} onChange={(v) => save({ background: v }, v ? 'Background updated' : 'Background removed')} />
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Preview</div>
            <BoardPreview background={bg} />
          </div>
        </div>
      </div>
    </Section>
  );
}

/** Turn an (empty) project into an aggregated board that shows other projects' issues and sprints together. */
function AggregateSection({ project }: { project: ProjectDetail }) {
  const patch = useProjectPatch(project);
  const { data: projects = [] } = useProjects();
  const [ids, setIds] = useState<string[]>(project.source_project_ids ?? []);
  const candidates = projects.filter((p) => p.id !== project.id && !p.archived && !p.source_project_ids);
  return (
    <Section title="Aggregated board" description="Show the issues and active sprints of other projects on this project's board, like a Jira board over several projects. Only a project without issues of its own can aggregate others.">
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {candidates.map((p) => {
            const on = ids.includes(p.id);
            return (
              <button
                key={p.id}
                onClick={() => setIds(on ? ids.filter((x) => x !== p.id) : [...ids, p.id])}
                className={cx('flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm', on ? 'border-brand-500 bg-brand-50 dark:bg-brand-600/10' : 'border-zinc-200 dark:border-zinc-700')}
              >
                <ProjectIcon project={p} size={20} />
                {p.name}
              </button>
            );
          })}
        </div>
        <Button variant="primary" onClick={() => patch({ source_project_ids: ids.length ? ids : null }, ids.length ? 'Board now aggregates the selected projects' : 'Aggregation removed')}>
          Save
        </Button>
      </div>
    </Section>
  );
}

function ProjectGeneral({ project }: { project: ProjectDetail }) {
  const patch = useProjectPatch(project);
  const nav = useNavigate();
  const { data: users = [] } = useUsers();
  const [f, setF] = useState({
    name: project.name,
    description: project.description,
    lead_id: project.lead_id ?? '',
    is_private: !!project.is_private,
    archived: !!project.archived,
    estimate_scale: project.estimate_scale,
    intake_enabled: !!project.intake_enabled,
    auto_archive_months: project.auto_archive_months ?? 0,
  });
  const [del, setDel] = useState(false);
  const [confirmKey, setConfirmKey] = useState('');
  return (
    <>
      <Section title="General">
        <div className="space-y-4">
          <Field label="Name">
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="Key" hint="Keys can't be changed after creation">
            <Input value={project.key} disabled className="w-40 font-mono" />
          </Field>
          <Field label="Description">
            <Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} className="min-h-16 font-sans" />
          </Field>
          <div className="flex flex-wrap gap-6 [&>label]:min-w-52">
            <Field label="Project lead">
              <Select value={f.lead_id} onChange={(e) => setF({ ...f, lead_id: e.target.value })}>
                <option value="">None</option>
                {users
                  .filter((u) => u.active && !u.is_bot)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Estimates">
              <Select value={f.estimate_scale} onChange={(e) => setF({ ...f, estimate_scale: e.target.value as any })}>
                <option value="fibonacci">Fibonacci points (1,2,3,5,8…)</option>
                <option value="linear">Linear points (1–10)</option>
                <option value="tshirt">T-shirt sizes (XS–XL)</option>
                <option value="hours">Hours</option>
              </Select>
            </Field>
          </div>
          <div className="space-y-2">
            <Toggle checked={f.is_private} onChange={(v) => setF({ ...f, is_private: v })} label="Private project — only explicit members can see it" />
            <Toggle checked={f.intake_enabled} onChange={(v) => setF({ ...f, intake_enabled: v })} label="Intake — let viewers, guests and Slack users file requests for triage" />
            <Toggle checked={f.archived} onChange={(v) => setF({ ...f, archived: v })} label="Archived — hidden from the sidebar" />
          </div>
          <Field label="Auto-archive completed issues after (months)" hint="0 disables auto-archive">
            <Input type="number" min={0} max={24} value={f.auto_archive_months} onChange={(e) => setF({ ...f, auto_archive_months: Number(e.target.value) })} className="w-24" />
          </Field>
          <Button
            variant="primary"
            onClick={() =>
              patch({
                name: f.name,
                description: f.description,
                lead_id: f.lead_id || null,
                is_private: f.is_private,
                archived: f.archived,
                estimate_scale: f.estimate_scale,
                intake_enabled: f.intake_enabled,
                auto_archive_months: f.auto_archive_months || null,
              })
            }
          >
            Save
          </Button>
        </div>
      </Section>
      <AppearanceSection project={project} />
      <AggregateSection project={project} />
      <Section title="Danger zone">
        <div className="flex items-center justify-between rounded-lg border border-red-200 p-3 dark:border-red-900/50">
          <div className="text-sm">
            <div className="font-medium">Delete this project</div>
            <div className="text-zinc-500">Permanently deletes all issues, sprints, epics, pages and comments.</div>
          </div>
          <Button variant="danger" onClick={() => setDel(true)}>
            Delete project
          </Button>
        </div>
      </Section>
      <ConfirmModal
        open={del}
        onClose={() => setDel(false)}
        title={`Delete ${project.name}`}
        confirmLabel="Delete forever"
        disabled={confirmKey !== project.key}
        onConfirm={async () => {
          try {
            await api(`/api/projects/${project.key}`, { method: 'DELETE' });
            nav('/');
            location.reload();
          } catch (e) {
            toastError(e);
          }
        }}
      >
        <p>
          This cannot be undone. Type <b className="font-mono">{project.key}</b> to confirm.
        </p>
        <Input value={confirmKey} onChange={(e) => setConfirmKey(e.target.value.toUpperCase())} className="font-mono" />
      </ConfirmModal>
    </>
  );
}

function ProjectMembers({ project }: { project: ProjectDetail }) {
  const qc = useQueryClient();
  const { data: users = [] } = useUsers();
  const [adding, setAdding] = useState('');
  const memberIds = new Set(project.members.map((m) => m.id));
  const setRole = async (uid: string, role: string) => {
    try {
      await api(`/api/projects/${project.key}/members/${uid}`, { method: 'PUT', body: { role } });
      qc.invalidateQueries({ queryKey: ['project', project.key] });
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (uid: string) => {
    try {
      await api(`/api/projects/${project.key}/members/${uid}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['project', project.key] });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Section
      title="Project members"
      description={project.is_private ? 'This project is private: only the people below (and workspace admins) can see it.' : 'This project is public: every workspace member (except guests) can view and edit it as a member. Add people here to make them project admins or viewers, or to give guests access.'}
    >
      <div className="mb-3 flex max-w-2xl gap-2">
        <Select value={adding} onChange={(e) => setAdding(e.target.value)}>
          <option value="">Add a person…</option>
          {users
            .filter((u) => u.active && !u.is_bot && !memberIds.has(u.id))
            .map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.email}){u.role === 'guest' ? ' — guest' : ''}
              </option>
            ))}
        </Select>
        <Button
          variant="primary"
          disabled={!adding}
          onClick={() => {
            setRole(adding, 'member');
            setAdding('');
          }}
        >
          Add
        </Button>
      </div>
      <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {project.members.map((m) => (
          <div key={m.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <Avatar user={{ name: m.name, color: m.color, avatar_url: m.avatar_url, is_bot: 0 }} size={24} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{m.name}</div>
              <div className="truncate text-xs text-zinc-500">
                {m.email} · workspace {m.org_role}
              </div>
            </div>
            <Select className="w-28" value={m.role} onChange={(e) => setRole(m.id, e.target.value)}>
              <option value="admin">Admin</option>
              <option value="member">Member</option>
              <option value="viewer">Viewer</option>
            </Select>
            <button onClick={() => remove(m.id)} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800" title="Remove">
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        {!project.members.length && <div className="px-3 py-3 text-sm text-zinc-500">No explicit members.</div>}
      </div>
    </Section>
  );
}

const CATEGORIES: { id: StateCategory; label: string; hint: string }[] = [
  { id: 'backlog', label: 'Backlog', hint: 'Not yet planned' },
  { id: 'unstarted', label: 'Unstarted', hint: 'Planned, not started' },
  { id: 'started', label: 'Started', hint: 'Work in progress' },
  { id: 'completed', label: 'Completed', hint: 'Done — counts toward burndown' },
  { id: 'cancelled', label: 'Cancelled', hint: "Won't do" },
];

function ProjectStates({ project }: { project: ProjectDetail }) {
  const sub = useSub(project, 'states');
  const [deleting, setDeleting] = useState<State | null>(null);
  const [moveTo, setMoveTo] = useState('');
  const sorted = [...project.states].sort((a, b) => a.position - b.position);
  const move = (s: State, dir: -1 | 1) => {
    // Move within the state's own category: that is the list the arrows sit in, and categories are ordered first everywhere.
    const peers = sorted.filter((x) => x.category === s.category);
    const i = peers.findIndex((x) => x.id === s.id);
    const other = peers[i + dir];
    if (!other) return;
    sub.update(s.id, { position: other.position });
    sub.update(other.id, { position: s.position });
  };
  return (
    <Section title="Workflow states" description="Every state belongs to a category; categories drive boards, burndown, 'done' detection and Claude's automatic transitions.">
      <div className="space-y-5">
        {CATEGORIES.map((c) => {
          const states = sorted.filter((s) => s.category === c.id);
          return (
            <div key={c.id}>
              <div className="mb-1 flex items-center gap-2 text-xs">
                <span className="font-semibold uppercase tracking-wide text-zinc-500">{c.label}</span>
                <span className="text-zinc-400">{c.hint}</span>
                <button
                  className="ml-auto text-brand-600"
                  onClick={() => sub.create({ name: `New ${c.label.toLowerCase()} state`, color: states[0]?.color ?? '#64748b', category: c.id })}
                >
                  + Add
                </button>
              </div>
              <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                {states.map((s) => (
                  <StateRow key={s.id} s={s} onMove={(d) => move(s, d)} onUpdate={(b) => sub.update(s.id, b)} onDelete={() => { setDeleting(s); setMoveTo(''); }} />
                ))}
                {!states.length && <div className="px-3 py-2 text-xs text-zinc-400">No states</div>}
              </div>
            </div>
          );
        })}
      </div>
      <ConfirmModal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete “${deleting?.name}”`}
        confirmLabel="Delete state"
        onConfirm={async () => {
          if (deleting && (await sub.remove(deleting.id, moveTo ? `?moveTo=${moveTo}` : ''))) setDeleting(null);
        }}
      >
        <Field label="Move its issues to">
          <Select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
            <option value="">(only if the state is empty)</option>
            {sorted
              .filter((s) => s.id !== deleting?.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </Select>
        </Field>
      </ConfirmModal>
    </Section>
  );
}

function StateRow({ s, onMove, onUpdate, onDelete }: { s: State; onMove: (d: -1 | 1) => void; onUpdate: (b: any) => void; onDelete: () => void }) {
  const [name, setName] = useState(s.name);
  useEffect(() => setName(s.name), [s.name]);
  return (
    <div className="flex items-center gap-2 px-3 py-1.5">
      <StateIcon category={s.category} color={s.color} className="size-6 shrink-0" />
      <ColorPicker value={s.color} onChange={(color) => onUpdate({ color })} />
      <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== s.name && onUpdate({ name: name.trim() })} className="flex-1 bg-transparent text-sm outline-none" />
      <Select className="w-32 text-xs" value={s.category} onChange={(e) => onUpdate({ category: e.target.value })}>
        {CATEGORIES.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </Select>
      <button onClick={() => onMove(-1)} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800" title="Move up">
        <ArrowUp className="size-3.5" />
      </button>
      <button onClick={() => onMove(1)} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800" title="Move down">
        <ArrowDown className="size-3.5" />
      </button>
      <button onClick={onDelete} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800" title="Delete">
        <Trash2 className="size-3.5" />
      </button>
    </div>
  );
}

const TYPE_ICONS = ['task', 'bug', 'story', 'epic', 'subtask', 'research', 'maintenance'];

function ProjectTypes({ project }: { project: ProjectDetail }) {
  const sub = useSub(project, 'types');
  const qc = useQueryClient();
  const [del, setDel] = useState<IssueType | null>(null);
  const sorted = [...project.types].sort((a, b) => a.position - b.position);
  // Local order while a reorder is being saved, so the row does not jump back until the refetch lands.
  const [order, setOrder] = useState<string[] | null>(null);
  useEffect(() => setOrder(null), [project.types]);
  const byId = new Map(sorted.map((t) => [t.id, t]));
  const ordered = order && order.length === sorted.length && order.every((id) => byId.has(id)) ? order.map((id) => byId.get(id)!) : sorted;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const onDragEnd = async (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = ordered.findIndex((t) => t.id === e.active.id);
    const to = ordered.findIndex((t) => t.id === e.over!.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(ordered, from, to);
    setOrder(next.map((t) => t.id));
    try {
      // Renumber 1..n; only rows whose position actually changes are written.
      await Promise.all(next.map((t, i) => (t.position === i + 1 ? null : api(`/api/projects/${project.key}/types/${t.id}`, { method: 'PATCH', body: { position: i + 1 } }))));
    } catch (err) {
      toastError(err);
      setOrder(null);
    }
    qc.invalidateQueries({ queryKey: ['project', project.key] });
  };
  return (
    <Section
      title="Issue types"
      description="Mirror your Jira types (Task, Bug, Story, Epic, Research, Maintenance…). Epics group issues as parents; sub-task types are used for AI breakdowns. Drag a row by its handle to reorder."
      actions={
        <Button size="sm" onClick={() => sub.create({ name: 'New type', color: '#64748b', icon: 'task' })}>
          <Plus className="size-3.5" /> Add type
        </Button>
      }
    >
      <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={ordered.map((t) => t.id)} strategy={verticalListSortingStrategy}>
            {ordered.map((t) => (
              <TypeRow key={t.id} t={t} onUpdate={(b) => sub.update(t.id, b)} onDelete={() => setDel(t)} />
            ))}
          </SortableContext>
        </DndContext>
      </div>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} title={`Delete “${del?.name}”`} confirmLabel="Delete type" onConfirm={async () => { if (del) await sub.remove(del.id); setDel(null); }}>
        Issues of this type keep existing without a type.
      </ConfirmModal>
    </Section>
  );
}

function TypeRow({ t, onUpdate, onDelete }: { t: IssueType; onUpdate: (b: any) => void; onDelete: () => void }) {
  const [name, setName] = useState(t.name);
  useEffect(() => setName(t.name), [t.name]);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: t.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cx('flex items-center gap-2 bg-white px-3 py-1.5 text-sm dark:bg-zinc-950', isDragging && 'relative z-10 shadow-md')}
    >
      <button ref={setActivatorNodeRef} {...attributes} {...listeners} className="-ml-1 shrink-0 cursor-grab touch-none rounded p-0.5 text-zinc-400 hover:bg-zinc-100 active:cursor-grabbing dark:hover:bg-zinc-800" title="Drag to reorder" aria-label={`Reorder ${t.name}`}>
        <GripVertical className="size-4" />
      </button>
      <TypeIcon type={t} className="size-6 shrink-0" />
      <ColorPicker value={t.color} onChange={(color) => onUpdate({ color })} />
      <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== t.name && onUpdate({ name: name.trim() })} className="flex-1 bg-transparent outline-none" />
      <Select className="max-w-32 shrink-0 text-xs" value={t.icon} onChange={(e) => onUpdate({ icon: e.target.value })}>
        {TYPE_ICONS.map((i) => (
          <option key={i} value={i}>
            {i}
          </option>
        ))}
      </Select>
      <label className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-zinc-500">
        <input type="checkbox" checked={!!t.is_epic} onChange={(e) => onUpdate({ is_epic: e.target.checked })} /> Epic
      </label>
      <label className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-zinc-500">
        <input type="checkbox" checked={!!t.is_subtask} onChange={(e) => onUpdate({ is_subtask: e.target.checked })} /> Sub-task
      </label>
      <button onClick={onDelete} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800">
        <Trash2 className="size-3.5" />
      </button>
    </div>
  );
}

function ProjectLabels({ project }: { project: ProjectDetail }) {
  const sub = useSub(project, 'labels');
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLOR_SWATCHES[5]);
  const [q, setQ] = useState('');
  const [del, setDel] = useState<Label | null>(null);
  const labels = project.labels.filter((l) => l.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Section title={`Labels (${project.labels.length})`} description="Labels can also be created inline from any issue's label picker.">
      <div className="mb-3 flex max-w-2xl items-center gap-2">
        <ColorPicker value={color} onChange={setColor} />
        <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && (sub.create({ name: name.trim(), color }), setName(''))} placeholder="New label, e.g. ACC-DSP" />
        <Button
          variant="primary"
          disabled={!name.trim()}
          onClick={() => {
            sub.create({ name: name.trim(), color });
            setName('');
          }}
        >
          Add
        </Button>
      </div>
      {project.labels.length > 10 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter labels…" className="mb-2 max-w-sm" />}
      <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {labels.map((l) => (
          <LabelRow key={l.id} l={l} onUpdate={(b) => sub.update(l.id, b)} onDelete={() => setDel(l)} />
        ))}
        {!labels.length && <div className="px-3 py-3 text-sm text-zinc-500">No labels.</div>}
      </div>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} title={`Delete “${del?.name}”`} confirmLabel="Delete label" onConfirm={async () => { if (del) await sub.remove(del.id); setDel(null); }}>
        The label is removed from all issues.
      </ConfirmModal>
    </Section>
  );
}

function LabelRow({ l, onUpdate, onDelete }: { l: Label; onUpdate: (b: any) => void; onDelete: () => void }) {
  const [name, setName] = useState(l.name);
  useEffect(() => setName(l.name), [l.name]);
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 text-sm">
      <ColorPicker value={l.color} onChange={(color) => onUpdate({ color })} />
      <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== l.name && onUpdate({ name: name.trim() })} className="flex-1 bg-transparent outline-none" />
      <button onClick={onDelete} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800">
        <Trash2 className="size-3.5" />
      </button>
    </div>
  );
}

const SLACK_EVENTS = [
  { id: 'issue.created', label: 'Issue created (and new intake requests)' },
  { id: 'issue.state', label: 'Status changed' },
  { id: 'issue.assigned', label: 'Assignees changed (assignees also get a DM)' },
  { id: 'comment.created', label: 'New comment' },
  { id: 'claude.finished', label: 'Claude run finished (with PR link)' },
];

function ProjectSlack({ project }: { project: ProjectDetail }) {
  const patch = useProjectPatch(project);
  const { data: ws } = useWorkspace();
  const [webhook, setWebhook] = useState(project.slack_webhook_url ?? '');
  const [channel, setChannel] = useState(project.slack_channel_id ?? '');
  const [events, setEvents] = useState<string[]>(project.slack_events);
  return (
    <Section title="Slack notifications" description="Post project activity to a channel. With the Tasklane bot connected (Settings → Integrations), the channel also maps /tasklane commands to this project so people can type `/tasklane create <text>` without a key.">
      <div className="space-y-4">
        <Field label="Channel ID (recommended, uses the bot)" hint={ws?.slack.botTokenConfigured ? 'Open the channel → channel name → About → Channel ID. Invite @Tasklane to private channels.' : 'Connect the Slack bot in workspace Settings → Integrations first.'}>
          <Input value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="C0123ABCD" />
        </Field>
        <Field label="…or incoming webhook URL" hint="Used instead of the bot when set">
          <Input value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://hooks.slack.com/services/…" />
        </Field>
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-zinc-600 dark:text-zinc-400">Events</div>
          {SLACK_EVENTS.map((e) => (
            <label key={e.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={events.includes(e.id)} onChange={(ev) => setEvents(ev.target.checked ? [...events, e.id] : events.filter((x) => x !== e.id))} />
              {e.label}
            </label>
          ))}
        </div>
        <Button variant="primary" onClick={() => patch({ slack_channel_id: channel.trim() || null, slack_webhook_url: webhook.trim(), slack_events: events })}>
          Save
        </Button>
      </div>
    </Section>
  );
}

function ProjectClaude({ project }: { project: ProjectDetail }) {
  const patch = useProjectPatch(project);
  const { data: ws } = useWorkspace();
  const [f, setF] = useState({
    repo_url: project.repo_url ?? '',
    repo_path: project.repo_path ?? '',
    default_branch: project.default_branch,
    claude_instructions: project.claude_instructions,
    claude_min_role: project.claude_min_role,
    claude_trigger_label_id: project.claude_trigger_label_id ?? '',
    claude_done_state_id: project.claude_done_state_id ?? '',
    claude_open_pr: !!project.claude_open_pr,
  });
  return (
    <Section title="Claude execution" description="Let Claude implement issues in this project's repository and open pull requests, or post implementation plans.">
      {!ws?.claude.apiKeyConfigured && <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">No Anthropic API key is configured yet — add one in workspace Settings → Integrations.</div>}
      <div className="space-y-4">
        <Field label="Repository URL" hint="HTTPS (uses the GitHub/Bitbucket token from Integrations) or SSH (uses the container's SSH key). Tasklane keeps its own clone.">
          <Input value={f.repo_url} onChange={(e) => setF({ ...f, repo_url: e.target.value })} placeholder="https://bitbucket.org/acme/core-panel.git" />
        </Field>
        <Field label="…or local repository path" hint="Absolute path to a git checkout mounted into the Tasklane container. Takes precedence over the URL.">
          <Input value={f.repo_path} onChange={(e) => setF({ ...f, repo_path: e.target.value })} placeholder="/repos/core-panel" />
        </Field>
        <Field label="Base branch">
          <Input value={f.default_branch} onChange={(e) => setF({ ...f, default_branch: e.target.value })} className="w-48 font-mono" />
        </Field>
        <Field label="Project instructions for Claude" hint="Appended to every run, like a CLAUDE.md addendum: how to run tests, coding conventions, areas to avoid, PR expectations.">
          <Textarea value={f.claude_instructions} onChange={(e) => setF({ ...f, claude_instructions: e.target.value })} className="min-h-32" placeholder={'Run `make test` before committing.\nNever touch migrations without a ticket that says so.'} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Who can run Claude">
            <Select value={f.claude_min_role} onChange={(e) => setF({ ...f, claude_min_role: e.target.value as any })}>
              <option value="member">Project members</option>
              <option value="admin">Project admins only</option>
            </Select>
          </Field>
          <Field label="Auto-run label" hint="Adding this label to an issue starts a run">
            <Select value={f.claude_trigger_label_id} onChange={(e) => setF({ ...f, claude_trigger_label_id: e.target.value })}>
              <option value="">None</option>
              {project.labels.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Move issue when the PR is opened to">
            <Select value={f.claude_done_state_id} onChange={(e) => setF({ ...f, claude_done_state_id: e.target.value })}>
              <option value="">Don't move</option>
              {project.states.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex items-end pb-1">
            <Toggle checked={f.claude_open_pr} onChange={(v) => setF({ ...f, claude_open_pr: v })} label="Open a pull request automatically" />
          </div>
        </div>
        <Button
          variant="primary"
          onClick={() =>
            patch({
              repo_url: f.repo_url.trim() || null,
              repo_path: f.repo_path.trim() || null,
              default_branch: f.default_branch.trim() || 'main',
              claude_instructions: f.claude_instructions,
              claude_min_role: f.claude_min_role,
              claude_trigger_label_id: f.claude_trigger_label_id || null,
              claude_done_state_id: f.claude_done_state_id || null,
              claude_open_pr: f.claude_open_pr,
            })
          }
        >
          <Bot className="size-4" /> Save
        </Button>
      </div>
    </Section>
  );
}

function ProjectForgejo({ project }: { project: ProjectDetail }) {
  const patch = useProjectPatch(project);
  const { data: ws } = useWorkspace();
  const { data: repos = [] } = useForgejoRepos(!!ws?.forgejo?.tokenConfigured);
  const [f, setF] = useState({
    dev_repo: project.dev_repo ?? '',
    dev_sync_states: !!project.dev_sync_states,
    dev_claude_review: !!project.dev_claude_review,
    dev_state_pr_opened_id: project.dev_state_pr_opened_id ?? '',
    dev_state_pr_merged_id: project.dev_state_pr_merged_id ?? '',
    dev_state_pr_closed_id: project.dev_state_pr_closed_id ?? '',
  });
  const stateSelect = (k: 'dev_state_pr_opened_id' | 'dev_state_pr_merged_id' | 'dev_state_pr_closed_id') => (
    <Select value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} disabled={!f.dev_sync_states}>
      <option value="">Don't move</option>
      {project.states.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </Select>
  );
  return (
    <Section
      title="Forgejo"
      description={`Branches, commits and pull requests that mention a ${project.key} key (e.g. ${project.key}-12 in a branch name, commit message or PR title) are linked to that issue automatically.`}
    >
      {!ws?.forgejo?.tokenConfigured && <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">Forgejo is not connected yet — a workspace admin can set it up in Settings → Integrations.</div>}
      <div className="space-y-4">
        <Field label="Default repository" hint="Suggested by Create branch on this project's issues. People can still pick another repository.">
          <Select value={f.dev_repo} onChange={(e) => setF({ ...f, dev_repo: e.target.value })}>
            <option value="">None</option>
            {f.dev_repo && !repos.some((r) => r.full_name === f.dev_repo) && <option value={f.dev_repo}>{f.dev_repo}</option>}
            {repos.map((r) => (
              <option key={r.full_name} value={r.full_name}>
                {r.full_name}
              </option>
            ))}
          </Select>
        </Field>
        <Toggle checked={f.dev_claude_review} onChange={(v) => setF({ ...f, dev_claude_review: v })} label="Review new pull requests with Claude (on the author's Claude seat)" />
        <Toggle checked={f.dev_sync_states} onChange={(v) => setF({ ...f, dev_sync_states: v })} label="Move issues when their pull requests change" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Pull request opened">{stateSelect('dev_state_pr_opened_id')}</Field>
          <Field label="Pull request merged">{stateSelect('dev_state_pr_merged_id')}</Field>
          <Field label="Closed without merging" hint="Only from the “opened” state">{stateSelect('dev_state_pr_closed_id')}</Field>
        </div>
        <p className="text-xs text-zinc-500">
          Issues that are done or cancelled are never moved, and an issue with another pull request still open stays where it is when one merges. Changes appear in the activity log as made by “Forgejo”.
        </p>
        <Button
          variant="primary"
          onClick={() =>
            patch({
              dev_repo: f.dev_repo || null,
              dev_sync_states: f.dev_sync_states,
              dev_claude_review: f.dev_claude_review,
              dev_state_pr_opened_id: f.dev_state_pr_opened_id || null,
              dev_state_pr_merged_id: f.dev_state_pr_merged_id || null,
              dev_state_pr_closed_id: f.dev_state_pr_closed_id || null,
            })
          }
        >
          <GitBranch className="size-4" /> Save
        </Button>
      </div>
    </Section>
  );
}
