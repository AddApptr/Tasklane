import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, queryClient, useMe, type AuthConfig } from '../api';
import { Button, Field, Input, LogoMark, Spinner, toastError } from '../ui';

function AuthCard({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-zinc-50 p-4 dark:bg-zinc-950">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <LogoMark className="size-10" />
          <div>
            <h1 className="text-xl font-semibold">{title}</h1>
            {subtitle && <p className="mt-1 text-sm text-zinc-500">{subtitle}</p>}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">{children}</div>
        <p className="mt-6 text-center text-xs text-zinc-400">Tasklane · self-hosted issue tracking</p>
      </div>
    </div>
  );
}

function GoogleButton({ href, label = 'Sign in with Google' }: { href: string; label?: string }) {
  return (
    <a href={href} className="flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-zinc-300 bg-white text-sm font-medium text-zinc-800 shadow-sm transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800">
      <svg viewBox="0 0 48 48" className="size-[18px]" aria-hidden>
        <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
        <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
        <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
      </svg>
      {label}
    </a>
  );
}

function Divider() {
  return (
    <div className="my-4 flex items-center gap-3 text-xs text-zinc-400">
      <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
      or
      <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
    </div>
  );
}

const domainHint = (a?: AuthConfig) => (a?.domains.length ? `Use your ${a.domains.map((d) => `@${d}`).join(' or ')} account` : undefined);

const safeNext = (n: string | null) => (n && n.startsWith('/') && !n.startsWith('//') ? n : '/');

export function LoginPage() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { data } = useMe();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  if (data?.needsSetup) return <Navigate to={`/setup${params.get('error') ? `?error=${encodeURIComponent(params.get('error')!)}` : ''}`} replace />;
  if (data?.user) return <Navigate to={safeNext(params.get('next'))} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/auth/login', { body: { email, password } });
      await queryClient.invalidateQueries();
      nav(safeNext(params.get('next')), { replace: true });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const auth = data?.auth;
  const error = params.get('error');
  return (
    <AuthCard title="Sign in to Tasklane" subtitle={auth?.google ? domainHint(auth) : undefined}>
      {error && <div className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</div>}
      {auth?.google && <GoogleButton href={`/api/auth/google/start?next=${encodeURIComponent(safeNext(params.get('next')))}`} />}
      {auth?.google && auth.password && <Divider />}
      {auth?.password !== false && (
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email">
          <Input type="email" autoFocus autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <Button variant="primary" className="w-full" disabled={busy}>
          {busy && <Spinner className="size-3" />} Sign in
        </Button>
        <p className="text-center text-xs text-zinc-500">Forgot your password? Ask a workspace admin for a reset link.</p>
      </form>
      )}
    </AuthCard>
  );
}

export function SetupPage() {
  const nav = useNavigate();
  const { data } = useMe();
  const [params] = useSearchParams();
  const error = params.get('error');
  const errorBox = error && <div className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</div>;
  const [form, setForm] = useState({ workspaceName: '', name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  if (data && !data.needsSetup) return <Navigate to="/" replace />;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/auth/setup', { body: form });
      await queryClient.invalidateQueries();
      nav('/', { replace: true });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  if (data?.auth?.google && !data.auth.password)
    return (
      <AuthCard title="Set up your workspace" subtitle="The first person to sign in becomes the workspace owner.">
        {errorBox}
        <GoogleButton href="/api/auth/google/start?next=/settings/workspace" label="Continue with Google" />
        {!!data.auth.domains.length && <p className="mt-3 text-center text-xs text-zinc-500">{domainHint(data.auth)}. Colleagues from the same domain can sign in right away.</p>}
      </AuthCard>
    );
  return (
    <AuthCard title="Set up your workspace" subtitle="You'll be the workspace owner. Invite your team afterwards.">
      {data?.auth?.google && (
        <>
          <GoogleButton href="/api/auth/google/start?next=/settings/workspace" label="Continue with Google" />
          <Divider />
        </>
      )}
      <form onSubmit={submit} className="space-y-4">
        <Field label="Workspace name">
          <Input autoFocus placeholder="Acme Engineering" value={form.workspaceName} onChange={set('workspaceName')} required />
        </Field>
        <Field label="Your name">
          <Input autoComplete="name" value={form.name} onChange={set('name')} required />
        </Field>
        <Field label="Email">
          <Input type="email" autoComplete="email" value={form.email} onChange={set('email')} required />
        </Field>
        <Field label="Password" hint="At least 8 characters">
          <Input type="password" autoComplete="new-password" minLength={8} value={form.password} onChange={set('password')} required />
        </Field>
        <Button variant="primary" className="w-full" disabled={busy}>
          {busy && <Spinner className="size-3" />} Create workspace
        </Button>
      </form>
    </AuthCard>
  );
}

export function InvitePage() {
  const { token } = useParams();
  const nav = useNavigate();
  const { data: invite, error, isLoading } = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api<{ email: string; role: string; name: string; google: boolean; password: boolean }>(`/api/invites/accept/${token}`),
    retry: false,
  });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (invite?.name) setName(invite.name);
  }, [invite?.name]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/invites/accept/${token}`, { body: { name, password } });
      await queryClient.invalidateQueries();
      nav('/', { replace: true });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  if (isLoading)
    return (
      <AuthCard title="Loading invite…">
        <div className="flex justify-center py-4">
          <Spinner />
        </div>
      </AuthCard>
    );
  if (error || !invite)
    return (
      <AuthCard title="Invite unavailable">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{(error as Error)?.message ?? 'This link is invalid or has expired.'} Ask a workspace admin for a new link.</p>
      </AuthCard>
    );
  const isReset = !!invite.name;
  return (
    <AuthCard
      title={isReset ? 'Set your password' : 'Join the workspace'}
      subtitle={
        <>
          {invite.email} · <span className="capitalize">{invite.role}</span>
        </>
      }
    >
      {invite.google && <GoogleButton href={`/api/auth/google/start?invite=${encodeURIComponent(token!)}`} label={`Continue with Google as ${invite.email}`} />}
      {invite.google && invite.password && <Divider />}
      {invite.password && (
      <form onSubmit={submit} className="space-y-4">
        <Field label="Your name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label={isReset ? 'New password' : 'Password'} hint="At least 8 characters">
          <Input type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <Button variant="primary" className="w-full" disabled={busy}>
          {busy && <Spinner className="size-3" />} {isReset ? 'Save and sign in' : 'Accept invite'}
        </Button>
      </form>
      )}
    </AuthCard>
  );
}

/**
 * OAuth consent for the remote MCP connector (claude.ai etc.). The public /tasklane/mcp/authorize
 * redirects here with a signed request; approving returns the browser to the client with a code.
 */
export function McpConnectPage() {
  const [params] = useSearchParams();
  const req = params.get('req') ?? '';
  const { data: me, isLoading: meLoading } = useMe();
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const info = useQuery({
    queryKey: ['mcp-connect', req],
    queryFn: () => api<{ client_name: string; redirect_host: string; user: { name: string; email: string } }>('/api/mcp/authorize/inspect', { body: { req } }),
    enabled: !!me?.user && !!req,
    retry: false,
  });
  if (meLoading) return null;
  if (!me?.user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;

  const decide = async (decision: 'allow' | 'deny') => {
    setBusy(decision);
    try {
      const r = await api<{ redirect_url: string }>('/api/mcp/authorize/approve', { body: { req, decision } });
      window.location.assign(r.redirect_url);
    } catch (err) {
      toastError(err);
      setBusy(null);
    }
  };

  const failed = !req || info.isError;
  return (
    <AuthCard title={info.data ? `Connect ${info.data.client_name}?` : 'Connect to Tasklane'}>
      {failed ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{(info.error as Error | null)?.message ?? 'This connection request is invalid.'} Start again from Claude.</p>
      ) : !info.data ? (
        <div className="flex justify-center py-4"><Spinner /></div>
      ) : (
        <div className="space-y-3 text-sm text-zinc-600 dark:text-zinc-400">
          <p>
            Signed in as <b className="text-zinc-900 dark:text-zinc-100">{info.data.user.name}</b> ({info.data.user.email}).
          </p>
          <p>
            <b className="text-zinc-900 dark:text-zinc-100">{info.data.client_name}</b> ({info.data.redirect_host}) will be able to see and change the projects and issues you can access, acting as you.
          </p>
          <p>Disconnect it any time under Profile → API tokens.</p>
          <div className="flex gap-2 pt-2">
            <Button className="flex-1" disabled={!!busy} onClick={() => decide('deny')}>
              {busy === 'deny' && <Spinner className="size-3" />} Cancel
            </Button>
            <Button variant="primary" className="flex-1" disabled={!!busy} onClick={() => decide('allow')}>
              {busy === 'allow' && <Spinner className="size-3" />} Allow
            </Button>
          </div>
        </div>
      )}
    </AuthCard>
  );
}
