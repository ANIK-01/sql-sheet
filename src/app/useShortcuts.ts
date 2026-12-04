import { useEffect } from 'react';
import { activeTab, set, toast } from '../state/store';
import { pickFiles } from '../features/files/actions';
import { closeTab, openQueryTab } from '../features/tabs/actions';

/** Ctrl+N connection · Ctrl+O open · Ctrl+T query · Ctrl+W close tab · Ctrl+F filter rows · Ctrl+K sidebar search */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const k = e.key.toLowerCase();
      const act: Record<string, () => void> = {
        n: () => set({ connDialog: {} }),
        o: () => pickFiles(),
        t: () => openQueryTab() || toast('Connect to a server or open a file first.', true),
        w: () => { const t = activeTab(); if (t) closeTab(t.id); },
        f: () => document.getElementById('row-filter')?.focus(),
        k: () => document.getElementById('sidebar-search')?.focus(),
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
