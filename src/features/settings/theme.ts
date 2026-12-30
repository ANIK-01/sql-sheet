import { getCurrentWindow } from '@tauri-apps/api/window';
import { api, type Settings } from '../../api';
import { fail, get, set } from '../../state/store';

/** Light, dark or follow the system. Also tells the native title bar. */
export function applyTheme(theme: Settings['theme']) {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  getCurrentWindow().setTheme(theme === 'system' ? null : theme).catch(() => {});
}

/** Accent colour, zebra rows and row height, as data attributes the stylesheet reads. */
export function applyAppearance(s: Pick<Settings, 'accent' | 'zebra' | 'compact'>) {
  const root = document.documentElement;
  if (s.accent && s.accent !== 'blue') root.dataset.accent = s.accent;
  else delete root.dataset.accent;
  if (s.zebra) root.dataset.zebra = '';
  else delete root.dataset.zebra;
  if (s.compact) root.dataset.density = 'compact';
  else delete root.dataset.density;
}

export async function loadSettings() {
  const s = await api.settings.get();
  set({ settings: s });
  applyTheme(s.theme);
  applyAppearance(s);
}

export async function saveSettings(patch: Partial<Settings>) {
  const next = { ...get().settings, ...patch };
  set({ settings: next });
  if (patch.theme) applyTheme(next.theme);
  applyAppearance(next);
  try {
    set({ settings: await api.settings.save(next) });
  } catch (e) {
    fail(e);
  }
}
