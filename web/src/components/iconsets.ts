// Free vector icon sets for project avatars, loaded on demand so they stay out of the main bundle.
//   Lucide (ISC)            — every icon, stored as 'lucide:PascalName'
//   Bootstrap Icons (MIT)   — icon font glyphs, stored as 'bi:kebab-name'
import { useEffect, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import biFontUrl from 'bootstrap-icons/font/fonts/bootstrap-icons.woff2?url';

let lucide: Record<string, LucideIcon> | null = null;
let lucideP: Promise<Record<string, LucideIcon>> | null = null;
export function loadLucide() {
  lucideP ??= import('lucide-react/icons/index').then((m) => {
    const all: Record<string, LucideIcon> = {};
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) if (/^[A-Z]/.test(k) && v) all[k] = v as LucideIcon;
    return (lucide = all);
  });
  return lucideP;
}

let bootstrap: Record<string, number> | null = null;
let bootstrapP: Promise<Record<string, number>> | null = null;
export function loadBootstrap() {
  bootstrapP ??= import('bootstrap-icons/font/bootstrap-icons.json').then((m) => {
    if (!document.getElementById('tl-bi-font')) {
      const style = document.createElement('style');
      style.id = 'tl-bi-font';
      style.textContent = `@font-face{font-family:"tl-bootstrap-icons";src:url("${biFontUrl}") format("woff2");font-display:block}`;
      document.head.appendChild(style);
    }
    return (bootstrap = (m.default ?? m) as Record<string, number>);
  });
  return bootstrapP;
}

/** Synchronous value when already loaded; otherwise loads and re-renders. */
export function useIconSet<T>(load: () => Promise<T>, current: () => T | null, enabled = true): T | null {
  const [v, setV] = useState<T | null>(current);
  useEffect(() => {
    if (!enabled || v) return;
    let live = true;
    load().then((x) => live && setV(x));
    return () => {
      live = false;
    };
  }, [enabled, v, load]);
  return v;
}
export const useLucideAll = (enabled = true) => useIconSet(loadLucide, () => lucide, enabled);
export const useBootstrapIcons = (enabled = true) => useIconSet(loadBootstrap, () => bootstrap, enabled);
