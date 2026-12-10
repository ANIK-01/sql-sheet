import { get, patchTab } from '../../state/store';

const KEY = 'sqlsheet.editorShare';

/** The editor's share of the height for new query tabs: the last one used. */
export function defaultShare(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v > 0.05 && v < 0.95 ? v : 0.35;
  } catch {
    return 0.35;
  }
}

export function setShare(tabId: string, share: number) {
  const v = Math.min(0.92, Math.max(0.08, share));
  patchTab(tabId, { editorShare: v, fold: null });
  try {
    localStorage.setItem(KEY, String(v));
  } catch {
    /* storage may be unavailable */
  }
}

/** Gives the editor or the results the whole height; the same again puts the split back. */
export function toggleFold(tabId: string, side: 'editor' | 'results') {
  const t = get().tabs.find((x) => x.id === tabId);
  if (t) patchTab(tabId, { fold: t.fold === side ? null : side });
}
