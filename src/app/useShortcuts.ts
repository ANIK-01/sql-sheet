import { useEffect } from 'react';
import { activeTab, get, set, toast } from '../state/store';
import { pickFiles } from '../features/files/actions';
import { activate, closeTab, closeTabs, cycleTab, openQueryTab, refreshTab, reopenClosedTab, setMode, turnPage } from '../features/tabs/actions';

/** Typing in a box or the SQL editor: keys that mean something there are left alone. */
const typing = () => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
};

/** App-wide keys. The full list is in KeysHelp (F1). */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const t = activeTab();
      const run = (f: () => unknown) => {
        e.preventDefault();
        f();
      };
      if (e.key === 'F1') return run(() => set({ keysHelp: true }));
      if (e.key === 'F5' && !mod && !e.altKey) {
        e.preventDefault(); // instead of reloading the whole app
        if (t && (t.kind === 'table' || t.kind === 'db')) refreshTab(t.id);
        return;
      }
      if (document.querySelector('.overlay')) return; // a dialog has the keys
      // tabs
      // Shift+Tab can arrive as an 'Unidentified' key (Linux), so look at the key's place too
      if (mod && (e.key === 'Tab' || e.code === 'Tab')) return run(() => cycleTab(e.shiftKey ? -1 : 1));
      if (mod && !e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp')) return run(() => cycleTab(e.key === 'PageDown' ? 1 : -1));
      if (mod && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const tabs = get().tabs;
        const pick = e.key === '9' ? tabs[tabs.length - 1] : tabs[Number(e.key) - 1];
        return run(() => pick && activate(pick.id));
      }
      if (mod && e.shiftKey && !e.altKey && k === 't') return run(() => reopenClosedTab() || toast('No closed tab to open again.'));
      if (mod && e.shiftKey && !e.altKey && k === 'w') return run(() => closeTabs(get().tabs.map((x) => x.id)));
      // the active table
      if (e.altKey && !mod && (e.key === '1' || e.key === '2') && t?.kind === 'table') return run(() => setMode(t.id, e.key === '1' ? 'data' : 'structure'));
      if (e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && t && !typing()) return run(() => turnPage(t.id, e.key === 'ArrowRight' ? 1 : -1));
      if (mod && !e.shiftKey && !e.altKey && e.key === '/' && !typing()) return run(() => set({ keysHelp: true }));
      if (!mod || e.shiftKey || e.altKey) return;
      const act: Record<string, () => void> = {
        n: () => set({ connDialog: {} }),
        o: () => pickFiles(),
        t: () => openQueryTab() || toast('Connect to a server or open a file first.', true),
        w: () => { if (t) closeTab(t.id); },
        f: () => document.getElementById('row-filter')?.focus(),
        k: () => document.getElementById('sidebar-search')?.focus(),
        p: () => set({ quickOpen: true }),
      };
      if (act[k]) run(act[k]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
