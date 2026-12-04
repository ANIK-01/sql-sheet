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

export async function loadSettings() {
  const s = await api.settings.get();
  set({ settings: s });
  applyTheme(s.theme);
}

export async function saveSettings(patch: Partial<Settings>) {
  const next = { ...get().settings, ...patch };
  set({ settings: next });
  if (patch.theme) applyTheme(next.theme);
  try {
    set({ settings: await api.settings.save(next) });
  } catch (e) {
    fail(e);
  }
}
