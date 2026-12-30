import { useEffect } from 'react';
import { activeTab, get, set, toast } from '../state/store';
import { pickFiles } from '../features/files/actions';
import { closeTab, closeTabs, openQueryTab, refreshTab } from '../features/tabs/actions';

/** Ctrl+P go to table · F5 refresh · Ctrl+N connection · Ctrl+O open · Ctrl+T query · Ctrl+W close tab · Ctrl+Shift+W close all · Ctrl+F filter rows · Ctrl+K sidebar search */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F5' && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); // instead of reloading the whole app
        const t = activeTab();
        if (t && (t.kind === 'table' || t.kind === 'db')) refreshTab(t.id);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        closeTabs(get().tabs.map((t) => t.id));
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const k = e.key.toLowerCase();
      const act: Record<string, () => void> = {
        n: () => set({ connDialog: {} }),
        o: () => pickFiles(),
        t: () => openQueryTab() || toast('Connect to a server or open a file first.', true),
        w: () => { const t = activeTab(); if (t) closeTab(t.id); },
        f: () => document.getElementById('row-filter')?.focus(),
        k: () => document.getElementById('sidebar-search')?.focus(),
        p: () => set({ quickOpen: true }),
      };
      if (act[k]) {
        e.preventDefault();
        act[k]();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
