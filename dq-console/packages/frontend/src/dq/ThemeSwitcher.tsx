// Theme picker (header, top right): every viewer can choose how the console looks.
// A theme is plain CSS from ./themes/*.css, loaded after dq.css + dq-overrides.css. It restyles only:
// it never moves, adds or hides anything and never changes what a button does.
// Files are imported raw (as written) so the /* @name */ comment survives the production build.
// "Standard" (no theme) is the default. The choice is remembered per browser; ?theme=<file name> overrides it.
import { useEffect, useState } from 'react';

const files = import.meta.glob('./themes/*.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const THEMES = Object.entries(files)
  .map(([path, css]) => {
    const file = path.split('/').pop()!.replace(/\.css$/, '');
    const name = /@name\s+([^*]+?)\s*\*\//.exec(css)?.[1] ?? file;
    return { file, name, css };
  })
  .sort((a, b) => a.file.localeCompare(b.file));

const KEY = 'dq-theme';

function initialTheme(): string {
  const fromUrl = new URLSearchParams(window.location.search).get('theme');
  if (fromUrl !== null) return fromUrl;
  try {
    const saved = localStorage.getItem(KEY) ?? '';
    return THEMES.some((t) => t.file === saved) ? saved : '';
  } catch { return ''; }
}

export function ThemeSwitcher() {
  const [theme, setTheme] = useState(initialTheme);

  useEffect(() => {
    let el = document.getElementById('dq-theme') as HTMLStyleElement | null;
    if (!el) { el = document.createElement('style'); el.id = 'dq-theme'; }
    document.head.appendChild(el); // (re)append so the theme is always the last stylesheet
    el.textContent = THEMES.find((t) => t.file === theme)?.css ?? '';
    // standard-fabric.css applies only while no theme file is picked
    document.documentElement.setAttribute('data-dq-theme', THEMES.some((t) => t.file === theme) ? theme : 'standard');
    try { localStorage.setItem(KEY, theme); } catch { /* storage blocked: the choice lasts for this visit only */ }
  }, [theme]);

  if (new URLSearchParams(window.location.search).has('mockup')) return null; // static mock-ups are built without it
  return (
    <label className="themepick" title="Choose how the console looks (only for you, in this browser)">
      <span className="muted">Theme</span>
      <select value={theme} onChange={(e) => setTheme(e.target.value)} aria-label="Theme">
        <option value="">Standard</option>
        {THEMES.map((t) => <option key={t.file} value={t.file}>{t.name}</option>)}
      </select>
    </label>
  );
}
