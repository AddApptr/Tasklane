// Project appearance: Jira-style project avatars (emoji, icon or uploaded image) and board backgrounds.
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Activity,
  Anchor,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Box,
  Brain,
  Briefcase,
  Bug,
  Building2,
  Calendar,
  Camera,
  Cloud,
  Code,
  Coffee,
  Compass,
  Cpu,
  CreditCard,
  Database,
  DollarSign,
  Flag,
  Flame,
  Gamepad2,
  Gauge,
  Gem,
  Globe,
  GraduationCap,
  Heart,
  ImagePlus,
  Key,
  Layers,
  Leaf,
  Lightbulb,
  Lock,
  Mail,
  Map as MapIcon,
  Megaphone,
  MessageSquare,
  Monitor,
  Moon,
  Music,
  Network,
  Package,
  Palette,
  PenTool,
  PieChart,
  Plug,
  Puzzle,
  Radio,
  Rocket,
  RotateCcw,
  Search,
  Server,
  Settings,
  Shield,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Star,
  Sun,
  Target,
  Terminal,
  TrendingUp,
  Trophy,
  Truck,
  Upload,
  Users,
  Wifi,
  Workflow,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { api, type Project } from '../api';
import { Button, ColorPicker, Popover, Spinner, cx, toastError } from '../ui';
import { EmojiPicker } from './emoji';
import { useBootstrapIcons, useLucideAll } from './iconsets';

type Appearance = Pick<Project, 'key' | 'name' | 'color'> & { icon?: string | null; background?: string | null };

// ---------- Icons ----------
export const PROJECT_ICONS: Record<string, LucideIcon> = {
  Rocket, Zap, Target, Flag, Star, Heart, Flame, Sparkles, Trophy, Gem,
  Code, Terminal, Database, Server, Cloud, Cpu, Network, Workflow, Plug, Wifi,
  Globe, Shield, Lock, Key, Bug, Wrench, Settings, Gauge, Activity, Search,
  Layers, Box, Package, Truck, ShoppingCart, CreditCard, DollarSign, BarChart3, PieChart, TrendingUp,
  Smartphone, Monitor, Megaphone, Mail, MessageSquare, Bell, Users, Briefcase, Building2, Calendar,
  Lightbulb, Brain, Bot, Palette, PenTool, Camera, Music, Gamepad2, Puzzle, BookOpen,
  GraduationCap, Leaf, Sun, Moon, Coffee, Anchor, Compass, Map: MapIcon, Radio,
};


export const assetUrl = (ref: string) => `/api/project-assets/${ref.slice('image:'.length)}`;

/** The project's avatar: uploaded image, emoji, Lucide icon, or the key's initials on the project colour. */
export function ProjectIcon({ project, size = 20, className }: { project: Appearance; size?: number; className?: string }) {
  const icon = project.icon ?? '';
  const lucideName = icon.startsWith('lucide:') ? icon.slice(7) : null;
  const curated = lucideName ? PROJECT_ICONS[lucideName] : undefined;
  const allLucide = useLucideAll(!!lucideName && !curated);
  const biName = icon.startsWith('bi:') ? icon.slice(3) : null;
  const bi = useBootstrapIcons(!!biName);
  const radius = Math.max(3, Math.round(size / 4.5));
  const base: CSSProperties = { width: size, height: size, borderRadius: radius };
  const cls = cx('inline-flex shrink-0 select-none items-center justify-center overflow-hidden', className);
  if (icon.startsWith('image:'))
    return <img src={assetUrl(icon)} alt="" className={cx(cls, 'object-cover')} style={base} title={project.name} />;
  if (icon.startsWith('emoji:'))
    return (
      <span className={cls} style={{ ...base, background: `${project.color}22`, fontSize: Math.round(size * 0.68), lineHeight: 1 }} title={project.name}>
        {icon.slice(6)}
      </span>
    );
  if (biName)
    return (
      <span className={cx(cls, 'text-white')} style={{ ...base, background: project.color }} title={project.name}>
        {bi?.[biName] && <span style={{ fontFamily: 'tl-bootstrap-icons', fontSize: Math.round(size * 0.58), lineHeight: 1 }}>{String.fromCodePoint(bi[biName])}</span>}
      </span>
    );
  const Lucide = curated ?? (lucideName ? allLucide?.[lucideName] : undefined);
  if (lucideName)
    return (
      <span className={cx(cls, 'text-white')} style={{ ...base, background: project.color }} title={project.name}>
        {Lucide && <Lucide style={{ width: size * 0.62, height: size * 0.62 }} strokeWidth={2.25} />}
      </span>
    );
  return (
    <span className={cx(cls, 'font-bold text-white')} style={{ ...base, background: project.color, fontSize: Math.max(8, Math.round(size * 0.45)) }} title={project.name}>
      {project.key.slice(0, 2)}
    </span>
  );
}

/** Several projects' icons as overlapping chips (like an avatar stack): the projects a combined board shows. */
export function ProjectIconStack({ projects, size = 20, max = 4, className, ringClassName = 'ring-white dark:ring-zinc-950' }: { projects: Appearance[]; size?: number; max?: number; className?: string; /** Ring colour: the background the stack sits on. */ ringClassName?: string }) {
  const shown = projects.slice(0, max);
  const radius = Math.max(3, Math.round(size / 4.5));
  return (
    <span className={cx('flex shrink-0 items-center', className)} title={projects.map((p) => p.name).join(' + ')}>
      {shown.map((p, i) => (
        // The ring cuts each chip out of the one under it; earlier projects sit on top.
        <span key={p.key} className={cx('relative flex ring-2', ringClassName)} style={{ borderRadius: radius, marginLeft: i ? -Math.round(size * 0.3) : 0, zIndex: shown.length - i }}>
          <ProjectIcon project={p} size={size} />
        </span>
      ))}
      {projects.length > max && <span className="pl-1 text-xs text-zinc-500">+{projects.length - max}</span>}
    </span>
  );
}

// ---------- Backgrounds ----------
export const BOARD_BACKGROUNDS: Record<string, { label: string; css: string; dark?: boolean }> = {
  sunrise: { label: 'Sunrise', css: 'linear-gradient(135deg, #ffb88c 0%, #ff8a8a 50%, #ea6c9c 100%)' },
  ocean: { label: 'Ocean', css: 'linear-gradient(135deg, #2193b0 0%, #6dd5ed 100%)' },
  forest: { label: 'Forest', css: 'linear-gradient(135deg, #134e5e 0%, #71b280 100%)', dark: true },
  grape: { label: 'Grape', css: 'linear-gradient(135deg, #6a11cb 0%, #2575fc 100%)', dark: true },
  candy: { label: 'Candy', css: 'linear-gradient(135deg, #f093fb 0%, #f5576c 100%)' },
  aurora: { label: 'Aurora', css: 'linear-gradient(135deg, #00c9ff 0%, #92fe9d 100%)' },
  mint: { label: 'Mint', css: 'linear-gradient(135deg, #d4fc79 0%, #96e6a1 100%)' },
  ember: { label: 'Ember', css: 'linear-gradient(135deg, #f12711 0%, #f5af19 100%)' },
  dusk: { label: 'Dusk', css: 'linear-gradient(135deg, #2c3e50 0%, #fd746c 100%)', dark: true },
  slate: { label: 'Slate', css: 'linear-gradient(135deg, #485563 0%, #29323c 100%)', dark: true },
  night: { label: 'Night', css: 'linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)', dark: true },
  sand: { label: 'Sand', css: 'linear-gradient(135deg, #f3e7d3 0%, #d8c3a5 100%)' },
};

/** CSS for a board background value, or undefined when the board is plain. */
export function boardBackgroundStyle(bg?: string | null): CSSProperties | undefined {
  if (!bg) return undefined;
  if (bg.startsWith('preset:')) {
    const p = BOARD_BACKGROUNDS[bg.slice(7)];
    return p ? { background: p.css } : undefined;
  }
  if (bg.startsWith('color:')) return { background: bg.slice(6) };
  if (bg.startsWith('image:')) return { backgroundImage: `url(${assetUrl(bg)})`, backgroundSize: 'cover', backgroundPosition: 'center' };
  return undefined;
}

async function uploadAsset(projectKey: string, kind: 'icon' | 'background', file: File) {
  const form = new FormData();
  form.append('file', file);
  return api<{ ref: string }>(`/api/projects/${projectKey}/assets?kind=${kind}`, { form });
}

function UploadButton({ projectKey, kind, onUploaded, children }: { projectKey: string; kind: 'icon' | 'background'; onUploaded: (ref: string) => void; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setBusy(true);
          try {
            onUploaded((await uploadAsset(projectKey, kind, f)).ref);
          } catch (err) {
            toastError(err);
          } finally {
            setBusy(false);
            e.target.value = '';
          }
        }}
      />
      <Button type="button" size="sm" onClick={() => input.current?.click()} disabled={busy}>
        {busy ? <Spinner className="size-3" /> : <Upload className="size-3.5" />} {children}
      </Button>
    </>
  );
}

const tabCls = (on: boolean) => cx('rounded px-2 py-1 text-xs font-medium', on ? 'bg-white shadow-sm dark:bg-zinc-700' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200');

const GRID_CAP = 270;
const kebab = (n: string) => n.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Za-z])([0-9])/g, '$1-$2').toLowerCase();

/** Searchable grid of vector icons drawn on the project colour. */
function VectorGrid({ items, value, color, onPick, loading, credit }: { items: { id: string; name: string; render: () => ReactNode }[]; value: string | null; color: string; onPick: (id: string) => void; loading: boolean; credit: ReactNode }) {
  const [q, setQ] = useState('');
  const terms = q.toLowerCase().trim().split(/[\s-]+/).filter(Boolean);
  const hits = terms.length ? items.filter((i) => terms.every((t) => i.name.includes(t))) : items;
  const shown = hits.slice(0, GRID_CAP);
  return (
    <>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${items.length ? items.length.toLocaleString() + ' ' : ''}icons`} className="mb-2 h-8 w-full rounded-md border border-zinc-200 bg-transparent px-2.5 text-xs outline-none focus:border-brand-500 dark:border-zinc-700" />
      <div className="grid h-60 auto-rows-min grid-cols-9 gap-1 overflow-y-auto pr-0.5 scrollbar-thin">
        {loading ? (
          <div className="col-span-9 flex h-56 items-center justify-center"><Spinner className="size-5" /></div>
        ) : !shown.length ? (
          <div className="col-span-9 py-10 text-center text-xs text-zinc-400">No icons match “{q}”</div>
        ) : (
          shown.map((i) => (
            <button
              type="button"
              key={i.id}
              title={i.name}
              onClick={() => onPick(i.id)}
              className={cx('flex size-8 items-center justify-center rounded-md text-white transition hover:scale-110', value === i.id && 'ring-2 ring-zinc-900 ring-offset-1 dark:ring-white dark:ring-offset-zinc-900')}
              style={{ background: color }}
            >
              {i.render()}
            </button>
          ))
        )}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-zinc-500">
        <span>{hits.length > GRID_CAP ? `Showing ${GRID_CAP} of ${hits.length.toLocaleString()} — search to narrow` : `${hits.length.toLocaleString()} icons`}</span>
        <span className="text-zinc-400">{credit}</span>
      </div>
    </>
  );
}

function LucideTab({ value, color, onPick }: { value: string | null; color: string; onPick: (v: string) => void }) {
  const all = useLucideAll();
  // Curated icons first, then the full set alphabetically.
  const items = all
    ? [...new Set([...Object.keys(PROJECT_ICONS), ...Object.keys(all).sort()])].filter((n) => all[n] || PROJECT_ICONS[n]).map((n) => {
        const I = PROJECT_ICONS[n] ?? all[n];
        return { id: `lucide:${n}`, name: kebab(n), render: () => <I className="size-4" strokeWidth={2.25} /> };
      })
    : [];
  return <VectorGrid items={items} value={value} color={color} onPick={onPick} loading={!all} credit="Lucide · ISC" />;
}

function BootstrapTab({ value, color, onPick }: { value: string | null; color: string; onPick: (v: string) => void }) {
  const bi = useBootstrapIcons();
  const items = bi
    ? Object.entries(bi).map(([n, cp]) => ({ id: `bi:${n}`, name: n, render: () => <span style={{ fontFamily: 'tl-bootstrap-icons', fontSize: 16, lineHeight: 1 }}>{String.fromCodePoint(cp)}</span> }))
    : [];
  return <VectorGrid items={items} value={value} color={color} onPick={onPick} loading={!bi} credit="Bootstrap Icons · MIT" />;
}

/** Popover picker for the project avatar: any emoji, Lucide or Bootstrap icon (on the project colour), or an uploaded image. */
export function IconPicker({ project, value, color, onChange }: { project: Appearance; value: string | null; color: string; onChange: (v: string | null) => void }) {
  type Tab = 'emoji' | 'lucide' | 'bootstrap' | 'upload';
  const initial: Tab = value?.startsWith('lucide:') ? 'lucide' : value?.startsWith('bi:') ? 'bootstrap' : value?.startsWith('image:') ? 'upload' : 'emoji';
  const [tab, setTab] = useState<Tab>(initial);
  const preview = { ...project, color, icon: value };
  const tabs: [Tab, string][] = [
    ['emoji', 'Emoji'],
    ['lucide', 'Lucide'],
    ['bootstrap', 'Bootstrap'],
    ['upload', 'Upload'],
  ];
  return (
    <Popover
      width={360}
      trigger={({ toggle }) => (
        <button type="button" onClick={toggle} className="group relative rounded-lg ring-offset-2 hover:ring-2 hover:ring-brand-500/50 dark:ring-offset-zinc-950" title="Change icon">
          <ProjectIcon project={preview} size={56} />
          <span className="absolute -bottom-1 -right-1 rounded-full border border-zinc-200 bg-white p-1 text-zinc-500 shadow-sm dark:border-zinc-700 dark:bg-zinc-900">
            <ImagePlus className="size-3" />
          </span>
        </button>
      )}
    >
      {(close) => {
        const pick = (v: string | null) => {
          onChange(v);
          close();
        };
        return (
          <div className="p-2">
            <div className="mb-2 flex items-center gap-1">
              <div className="flex rounded-md bg-zinc-100 p-0.5 dark:bg-zinc-800">
                {tabs.map(([id, label]) => (
                  <button key={id} type="button" className={tabCls(tab === id)} onClick={() => setTab(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => pick(null)} className="ml-auto flex items-center gap-1 rounded px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" title="Back to the key's initials">
                <RotateCcw className="size-3" /> Reset
              </button>
            </div>
            {tab === 'emoji' && (
              <div className="-mx-2 -mb-2">
                <EmojiPicker onPick={(e) => pick(`emoji:${e}`)} />
              </div>
            )}
            {tab === 'lucide' && <LucideTab value={value} color={color} onPick={pick} />}
            {tab === 'bootstrap' && <BootstrapTab value={value} color={color} onPick={pick} />}
            {tab === 'upload' && (
              <div className="flex flex-col items-center gap-3 py-4 text-center">
                <ProjectIcon project={preview} size={64} />
                <UploadButton projectKey={project.key} kind="icon" onUploaded={pick}>
                  Upload image
                </UploadButton>
                <p className="text-[11px] text-zinc-500">Square PNG, JPEG, GIF or WebP, up to 5 MB. 128×128 or larger looks best.</p>
              </div>
            )}
          </div>
        );
      }}
    </Popover>
  );
}

/** Grid of board backgrounds: none, gradient presets, a solid colour, or an uploaded image. */
export function BackgroundPicker({ projectKey, value, onChange }: { projectKey: string; value: string | null; onChange: (v: string | null) => void }) {
  const solid = value?.startsWith('color:') ? value.slice(6) : '#0ea5e9';
  const tile = 'relative h-14 overflow-hidden rounded-lg border transition hover:scale-[1.03]';
  const on = (v: string | null) => (value === v ? 'border-transparent ring-2 ring-brand-500 ring-offset-2 dark:ring-offset-zinc-950' : 'border-zinc-200 dark:border-zinc-700');
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        <button type="button" onClick={() => onChange(null)} className={cx(tile, on(null), 'flex items-center justify-center bg-zinc-50 text-xs text-zinc-500 dark:bg-zinc-900')}>
          None
        </button>
        {Object.entries(BOARD_BACKGROUNDS).map(([k, p]) => (
          <button type="button" key={k} onClick={() => onChange(`preset:${k}`)} className={cx(tile, on(`preset:${k}`))} style={{ background: p.css }} title={p.label}>
            <span className={cx('absolute bottom-1 left-1.5 text-[10px] font-semibold', p.dark ? 'text-white/90' : 'text-zinc-900/70')}>{p.label}</span>
          </button>
        ))}
        {value?.startsWith('image:') && (
          <button type="button" className={cx(tile, on(value))} style={boardBackgroundStyle(value)} title="Uploaded image">
            <span className="absolute bottom-1 left-1.5 rounded bg-black/40 px-1 text-[10px] font-semibold text-white">Image</span>
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="flex items-center gap-2">
          <ColorPicker value={solid} onChange={(c) => onChange(`color:${c}`)} />
          <span className={cx('text-xs', value?.startsWith('color:') ? 'font-medium text-zinc-800 dark:text-zinc-200' : 'text-zinc-500')}>Solid colour</span>
        </span>
        <UploadButton projectKey={projectKey} kind="background" onUploaded={onChange}>
          Upload image
        </UploadButton>
        <span className="text-[11px] text-zinc-500">Images up to 5 MB; landscape 1920×1080 works best.</span>
      </div>
    </div>
  );
}

/** Miniature board preview used in settings. */
export function BoardPreview({ background }: { background: string | null }) {
  return (
    <div className="flex h-28 gap-1.5 overflow-hidden rounded-lg border border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-950" style={boardBackgroundStyle(background)} data-board-bg={background ? '' : undefined}>
      {[3, 2, 1].map((n, i) => (
        <div key={i} className={cx('flex flex-1 flex-col gap-1 rounded-md p-1.5', background ? 'bg-[#f1f2f4]/85 backdrop-blur-sm dark:bg-zinc-900/80' : 'bg-[#f1f2f4] dark:bg-zinc-900')}>
          <div className="h-1.5 w-8 rounded bg-zinc-400/60" />
          {Array.from({ length: n }, (_, j) => (
            <div key={j} className="h-4 rounded bg-white shadow-sm dark:bg-zinc-800" />
          ))}
        </div>
      ))}
    </div>
  );
}
