import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Bot,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  FileText,
  Home,
  Inbox,
  Zap,
  LayoutGrid,
  ListTodo,
  LogOut,
  Moon,
  Plus,
  RefreshCcw,
  Search,
  Settings,
  SquareStack,
  Sun,
  Archive,
  Tray,
} from './icons';
import { api, queryClient, useLiveUpdates, useMe, useNotificationCount, useProjects, useWorkspace, type Issue, type Project } from './api';
import { ProjectIcon, ProjectIconStack } from './components/appearance';
import { Avatar, LogoMark, Modal, StateIcon, Toaster, TypeIcon, cx } from './ui';
import { CreateIssueHost, openCreateIssue } from './components/CreateIssueModal';
import { IssuePanel } from './pages/IssuePage';
import { ProjectIssuesPage, CyclesPage, CycleDetailPage, EpicsPage, EpicDetailPage, ArchivesPage, AggregateBacklogPage } from './pages/ProjectPages';
import { HomePage } from './pages/Home';
import { InboxPage } from './pages/Inbox';
import { MyIssuesPage } from './pages/MyIssues';
import { IntakePage } from './pages/Intake';
import { AnalyticsPage } from './pages/Analytics';
import { ReportsPage } from './pages/Reports';
import { PagesPage } from './pages/Docs';
import { SettingsPage, ProjectSettingsPage } from './pages/Settings';
import { ClaudeRunsPage } from './pages/ClaudeRuns';
import { LoginPage, SetupPage, InvitePage, McpConnectPage } from './pages/Auth';

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/invite/:token" element={<InvitePage />} />
          <Route path="/connect/mcp" element={<McpConnectPage />} />
          <Route path="/*" element={<AuthGate />} />
        </Routes>
        <Toaster />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

function AuthGate() {
  const { data, isLoading } = useMe();
  if (isLoading) return null;
  if (data?.needsSetup) return <Navigate to="/setup" replace />;
  if (!data?.user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <Shell />;
}

function useDarkMode(): [boolean, (v: boolean) => void] {
  const [dark, setDark] = useState(() => {
    try {
      const s = localStorage.getItem('tl-theme');
      return s ? s === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('tl-theme', dark ? 'dark' : 'light');
    } catch {}
  }, [dark]);
  return [dark, setDark];
}

function Shell() {
  useLiveUpdates(true);
  const [params, setParams] = useSearchParams();
  const peek = params.get('peek');
  const loc = useLocation();
  const projectKey = /^\/p\/([^/]+)/.exec(loc.pathname)?.[1];
  const [paletteOpen, setPaletteOpen] = useState(false);
  const nav = useNavigate();
  const peekRef = useRef<HTMLElement>(null);

  // The peek panel closes on a click anywhere outside it. Popovers, modals, toasts and the emoji picker render in
  // portals with `fixed` positioning outside the panel, so a click in one of those still counts as "inside".
  useEffect(() => {
    if (!peek) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || peekRef.current?.contains(t) || t.closest('.fixed')) return;
      const next = new URLSearchParams(params);
      next.delete('peek');
      setParams(next);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [peek, params, setParams]);

  // Global keyboard shortcuts (Plane/Linear style).
  useEffect(() => {
    let g = false;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        // A markdown editor has already used ⌘K to insert a link.
        if (e.defaultPrevented) return;
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (g) {
        g = false;
        const k = projectKey;
        const map: Record<string, string> = { h: '/', i: '/inbox', m: '/my-issues', a: '/analytics', r: '/reports', s: '/settings' };
        if (k) Object.assign(map, { b: `/p/${k}/issues?layout=board`, l: `/p/${k}/issues?layout=list`, c: `/p/${k}/cycles`, o: `/p/${k}/epics`, p: `/p/${k}/pages` });
        if (map[e.key]) nav(map[e.key]);
        return;
      }
      if (e.key === 'g') g = true;
      else if (e.key === 'c') {
        e.preventDefault();
        openCreateIssue({ projectKey });
      } else if (e.key === '/') {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [projectKey, nav]);

  return (
    <div className="flex h-full">
      <Sidebar onSearch={() => setPaletteOpen(true)} />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/my-issues" element={<MyIssuesPage />} />
          <Route path="/analytics" element={<AnalyticsPage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="/claude" element={<ClaudeRunsPage />} />
          <Route path="/settings/*" element={<SettingsPage />} />
          <Route path="/issue/:key" element={<IssueRoute />} />
          <Route path="/p/:key" element={<ProjectRedirect />} />
          <Route path="/p/:key/issues" element={<ProjectIssuesPage />} />
          <Route path="/p/:key/cycles" element={<CyclesPage />} />
          <Route path="/p/:key/cycles/:cycleId" element={<CycleDetailPage />} />
          <Route path="/p/:key/backlog" element={<AggregateBacklogPage />} />
          <Route path="/p/:key/epics" element={<EpicsPage />} />
          <Route path="/p/:key/epics/:epicKey" element={<EpicDetailPage />} />
          <Route path="/p/:key/modules/*" element={<LegacyModulesRedirect />} />
          <Route path="/p/:key/views" element={<LegacyViewsRedirect />} />
          <Route path="/p/:key/archives" element={<ArchivesPage />} />
          <Route path="/p/:key/intake" element={<IntakePage />} />
          <Route path="/p/:key/pages" element={<PagesPage />} />
          <Route path="/p/:key/pages/:pageId" element={<PagesPage />} />
          <Route path="/p/:key/analytics" element={<AnalyticsPage />} />
          <Route path="/p/:key/settings/*" element={<ProjectSettingsPage />} />
          <Route path="*" element={<div className="p-8 text-zinc-500">Page not found</div>} />
        </Routes>
      </main>
      {peek && (
        // Tinted, not the page background (white; zinc-950 in dark), so the open issue reads as a layer over the list; its
        // white cards stand out on it.
        <aside ref={peekRef} className="fixed inset-y-0 right-0 z-30 flex w-full max-w-[850px] flex-col border-l border-zinc-300 bg-[#f7f7f8] shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">
          <IssuePanel
            issueKey={peek}
            mode="peek"
            onClose={() => {
              params.delete('peek');
              setParams(params);
            }}
          />
        </aside>
      )}
      <CreateIssueHost currentProjectKey={projectKey} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} projectKey={projectKey} />
    </div>
  );
}

function IssueRoute() {
  const { key } = useParams();
  const nav = useNavigate();
  return <IssuePanel issueKey={key!} mode="page" onClose={() => nav(-1)} />;
}

function ProjectRedirect() {
  const { key } = useParams();
  return <Navigate to={`/p/${key}/issues`} replace />;
}

// ---------- Sidebar ----------
function NavItem({ to, icon, children, badge, end }: { to: string; icon: ReactNode; children: ReactNode; badge?: number; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        // Active: tinted text (icon included) on the highlight.
        cx('group flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-zinc-200/60 dark:hover:bg-zinc-800', isActive ? 'bg-zinc-200/80 font-medium text-brand-700 dark:bg-zinc-800 dark:text-brand-400' : 'text-zinc-700 dark:text-zinc-300')
      }
    >
      <span className="text-zinc-500 group-aria-[current=page]:text-inherit">{icon}</span>
      <span className="flex-1 truncate">{children}</span>
      {!!badge && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] font-semibold text-white">{badge}</span>}
    </NavLink>
  );
}

/** Point the browser tab icon at the workspace logo, falling back to the built-in icon from index.html. */
function useFavicon(url: string | null | undefined) {
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    const original = link.dataset.default ?? link.getAttribute('href') ?? '';
    link.dataset.default = original;
    link.href = url || original;
  }, [url]);
}

function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { data: me } = useMe();
  const { data: projects = [] } = useProjects();
  const { data: ws } = useWorkspace();
  const { data: count } = useNotificationCount();
  useFavicon(ws?.logoUrl);
  const [dark, setDark] = useDarkMode();
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('tl-sidebar') ?? '{}');
    } catch {
      return {};
    }
  });
  const toggle = (k: string) =>
    setExpanded((e) => {
      const n = { ...e, [k]: !e[k] };
      try {
        localStorage.setItem('tl-sidebar', JSON.stringify(n));
      } catch {}
      return n;
    });
  const loc = useLocation();
  const active = projects.filter((p) => !p.archived);
  const user = me?.user;

  return (
    <nav className="flex w-[270px] shrink-0 flex-col border-r border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/60">
      {/* Same 56 px as the page headers, so the two bottom borders form one line across the window. */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-zinc-200 px-3 dark:border-zinc-800">
        <Link to="/" className="flex min-w-0 flex-1 items-center gap-2 rounded-md" title="Home">
          {ws?.logoUrl ? (
            <img src={ws.logoUrl} alt="" className="size-[38px] shrink-0 rounded-lg object-contain" />
          ) : (
            <LogoMark className="size-[38px]" />
          )}
          <div className="truncate text-base font-semibold">{ws?.name ?? 'Tasklane'}</div>
        </Link>
        <button onClick={() => setDark(!dark)} className="rounded-md p-2 text-zinc-500 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-800" title="Toggle theme">
          {dark ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
        </button>
      </div>
      <div className="flex gap-1.5 px-3 pb-2 pt-3">
        <button onClick={() => openCreateIssue()} className="flex flex-1 cursor-pointer items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-[13px] font-medium shadow-sm hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800">
          <Plus className="size-4" /> New issue <kbd className="ml-auto rounded border border-zinc-200 px-1 font-sans text-[10px] leading-4 text-zinc-400 dark:border-zinc-700">C</kbd>
        </button>
        <button onClick={onSearch} className="cursor-pointer rounded-md border border-zinc-200 bg-white px-2 shadow-sm hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800" title="Search (⌘K)">
          <Search className="size-4 text-zinc-500" />
        </button>
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto px-3 pb-4 scrollbar-thin">
        <NavItem to="/" end icon={<Home className="size-4" />}>Home</NavItem>
        <NavItem to="/inbox" icon={<Inbox className="size-4" />} badge={count?.unread}>Inbox</NavItem>
        <NavItem to="/my-issues" icon={<ListTodo className="size-4" />}>My issues</NavItem>
        <NavItem to="/analytics" icon={<BarChart3 className="size-4" />}>Analytics</NavItem>
        <NavItem to="/reports" icon={<ClipboardCheck className="size-4" />}>Reports</NavItem>
        <NavItem to="/claude" icon={<Bot className="size-4" />}>Claude runs</NavItem>

        <div className="flex items-center justify-between px-2 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
          Projects
          {user?.role !== 'guest' && (
            <NavLink to="/settings/projects/new" className="rounded p-0.5 hover:bg-zinc-200 dark:hover:bg-zinc-800" title="New project">
              <Plus className="size-3.5" />
            </NavLink>
          )}
        </div>
        {active.map((p) => {
          const open = expanded[p.key] ?? loc.pathname.startsWith(`/p/${p.key}/`);
          const sources = p.source_project_ids?.map((id) => projects.find((x) => x.id === id)).filter((x): x is Project => !!x);
          return (
            <div key={p.id}>
              <button onClick={() => toggle(p.key)} className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-zinc-200/60 dark:hover:bg-zinc-800">
                {/* A combined board shows the icons of the projects it combines, overlapping like chips (as in its page titles). */}
                {sources ? <ProjectIconStack projects={sources} size={20} max={3} ringClassName="ring-zinc-50 dark:ring-zinc-900" /> : <ProjectIcon project={p} size={20} />}
                <span className="flex-1 truncate text-left">{p.name}</span>
                {open ? <ChevronDown className="size-3.5 text-zinc-400" /> : <ChevronRight className="size-3.5 text-zinc-400" />}
              </button>
              {open && (sources ? <AggregateNav p={p} sources={sources} /> : <ProjectNav p={p} />)}
            </div>
          );
        })}
        {!active.length && <div className="px-2 py-1 text-xs text-zinc-500">No projects yet</div>}
      </div>
      <div className="flex items-center gap-2 border-t border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <NavLink to="/settings/profile" className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
          {/* The shared Avatar: Google profile photo when there is one, initials on the chosen colour otherwise. */}
          <Avatar user={user} size={24} />
          <span className="truncate">{user?.name}</span>
        </NavLink>
        <NavLink to="/settings" className="rounded p-1 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800" title="Settings">
          <Settings className="size-4" />
        </NavLink>
        <button
          onClick={async () => {
            await api('/api/auth/logout', { method: 'POST', body: {} });
            location.href = '/login';
          }}
          className="rounded p-1 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800"
          title="Sign out"
        >
          <LogOut className="size-4" />
        </button>
      </div>
    </nav>
  );
}

function ProjectNav({ p }: { p: Project }) {
  const base = `/p/${p.key}`;
  return (
    <div className="ml-4 space-y-0.5 border-l border-zinc-200 pl-2 dark:border-zinc-800">
      <NavItem to={`${base}/issues`} icon={<LayoutGrid className="size-3.5" />}>Issues</NavItem>
      <NavItem to={`${base}/cycles`} icon={<RefreshCcw className="size-3.5" />}>Sprints</NavItem>
      <NavItem to={`${base}/epics`} icon={<Zap className="size-3.5" />}>Epics</NavItem>
      <NavItem to={`${base}/pages`} icon={<FileText className="size-3.5" />}>Pages</NavItem>
      {!!p.intake_enabled && <NavItem to={`${base}/intake`} icon={<Tray className="size-3.5" />}>Intake</NavItem>}
      <NavItem to={`${base}/analytics`} icon={<BarChart3 className="size-3.5" />}>Analytics</NavItem>
      <NavItem to={`${base}/archives`} icon={<Archive className="size-3.5" />}>Archives</NavItem>
      {p.my_role === 'admin' && <NavItem to={`${base}/settings`} icon={<Settings className="size-3.5" />}>Settings</NavItem>}
    </div>
  );
}

function AggregateNav({ p, sources }: { p: Project; sources: Project[] }) {
  const base = `/p/${p.key}`;
  return (
    <div className="ml-4 space-y-0.5 border-l border-zinc-200 pl-2 dark:border-zinc-800">
      {/* One entry: the Issues page's layouts are the backlog (List), the sprint board (Board) and the rest. */}
      <NavItem to={`${base}/issues`} icon={<LayoutGrid className="size-3.5" />}>Issues</NavItem>
      <div className="px-2 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Combines</div>
      {sources.map((s) => (
        <NavLink key={s.id} to={`/p/${s.key}/cycles`} className="flex items-center gap-2 rounded-md px-2 py-1 text-[12px] text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800">
          <span className="h-3 w-1 rounded-full" style={{ background: s.color }} />
          <span className="flex-1 truncate">{s.name}</span>
          <span className="text-[10px] text-zinc-400">{s.key}</span>
        </NavLink>
      ))}
      {p.my_role === 'admin' && <NavItem to={`${base}/settings`} icon={<Settings className="size-3.5" />}>Settings</NavItem>}
    </div>
  );
}

// ---------- Command palette (⌘K) ----------
function CommandPalette({ open, onClose, projectKey }: { open: boolean; onClose: () => void; projectKey?: string }) {
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const nav = useNavigate();
  const { data: projects = [] } = useProjects();
  const { data } = useQuery({
    queryKey: ['search', q],
    queryFn: () => api<{ issues: Issue[]; projects: Project[]; pages: { id: string; title: string; project_key: string }[] }>(`/api/search?q=${encodeURIComponent(q)}`),
    enabled: open && q.trim().length > 0,
    placeholderData: (prev) => prev,
  });
  useEffect(() => {
    if (open) {
      setQ('');
      setHi(0);
    }
  }, [open]);

  type Item = { id: string; label: ReactNode; hint?: string; run: () => void; section: string };
  const go = (to: string) => () => {
    nav(to);
    onClose();
  };
  const actions: Item[] = [
    { id: 'new', section: 'Actions', label: 'Create new issue', hint: 'C', run: () => { onClose(); openCreateIssue({ projectKey }); } },
    ...(projectKey
      ? [
          { id: 'board', section: 'Actions', label: `Open ${projectKey} board`, hint: 'G B', run: go(`/p/${projectKey}/issues?layout=board`) },
          { id: 'cycles', section: 'Actions', label: `Open ${projectKey} sprints`, hint: 'G C', run: go(`/p/${projectKey}/cycles`) },
        ]
      : []),
    { id: 'mine', section: 'Actions', label: 'My issues', hint: 'G M', run: go('/my-issues') },
    { id: 'inbox', section: 'Actions', label: 'Inbox', hint: 'G I', run: go('/inbox') },
    { id: 'reports', section: 'Actions', label: 'Reports: completed work', hint: 'G R', run: go('/reports') },
    { id: 'settings', section: 'Actions', label: 'Settings', hint: 'G S', run: go('/settings') },
    ...projects.map((p) => ({ id: 'p' + p.id, section: 'Projects', label: `${p.name}`, hint: p.key, run: go(`/p/${p.key}/issues`) })),
  ].filter((a) => !q || String(a.label).toLowerCase().includes(q.toLowerCase()) || a.hint?.toLowerCase() === q.toLowerCase());
  const results: Item[] = q.trim()
    ? [
        ...(data?.issues ?? []).map((i) => ({
          id: i.id,
          section: 'Issues',
          label: (
            <span className="flex items-center gap-2">
              <StateIcon category={i.state.category} color={i.state.color} />
              <TypeIcon type={i.type} className="size-3.5" />
              <span className="text-zinc-500">{i.key}</span>
              <span className="truncate">{i.title}</span>
            </span>
          ),
          run: go(`?peek=${i.key}`),
        })),
        ...(data?.pages ?? []).map((pg) => ({ id: pg.id, section: 'Pages', label: <span className="flex items-center gap-2"><FileText className="size-4 text-zinc-400" />{pg.title}</span>, hint: pg.project_key, run: go(`/p/${pg.project_key}/pages/${pg.id}`) })),
      ]
    : [];
  const items = [...results, ...actions];
  let lastSection = '';
  return (
    <Modal open={open} onClose={onClose} width={620}>
      <div className="flex items-center gap-2 border-b border-zinc-100 px-3 dark:border-zinc-800">
        <Search className="size-4 text-zinc-400" />
        <input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setHi(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setHi((h) => Math.min(h + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setHi((h) => Math.max(h - 1, 0));
            } else if (e.key === 'Enter') items[hi]?.run();
          }}
          placeholder="Search issues, pages, projects or type a command…"
          className="h-12 flex-1 bg-transparent text-[15px] outline-none"
        />
        <kbd className="text-xs text-zinc-400">esc</kbd>
      </div>
      <div className="max-h-[50vh] overflow-y-auto p-1.5 scrollbar-thin">
        {items.map((it, i) => {
          const header = it.section !== lastSection ? it.section : null;
          lastSection = it.section;
          return (
            <div key={it.id}>
              {header && <div className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">{header}</div>}
              <button onMouseEnter={() => setHi(i)} onClick={it.run} className={cx('flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm', i === hi && 'bg-zinc-100 dark:bg-zinc-800')}>
                <span className="min-w-0 flex-1 truncate">{it.label}</span>
                {it.hint && <span className="text-xs text-zinc-400">{it.hint}</span>}
              </button>
            </div>
          );
        })}
        {!items.length && <div className="py-8 text-center text-sm text-zinc-500">No results</div>}
      </div>
      <div className="flex gap-3 border-t border-zinc-100 px-3 py-2 text-[11px] text-zinc-400 dark:border-zinc-800">
        <span>↑↓ navigate</span>
        <span>↵ open</span>
        <span className="ml-auto">
          <SquareStack className="mr-1 inline size-3" />C new issue · G then B/L/C/I/M to jump
        </span>
      </div>
    </Modal>
  );
}

/** Old /modules URLs (bookmarks, Slack links) now live under /epics. */
function LegacyModulesRedirect() {
  const { key, '*': rest } = useParams();
  return <Navigate to={`/p/${key}/epics${rest ? `/${rest}` : ''}`} replace />;
}

/** Saved views were removed; old links land on the project's issues. */
function LegacyViewsRedirect() {
  const { key } = useParams();
  return <Navigate to={`/p/${key}/issues`} replace />;
}
