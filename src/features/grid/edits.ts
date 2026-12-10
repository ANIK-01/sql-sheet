import { api, type Change, type Page } from '../../api';
import { fail, get, set, toast, type Tab } from '../../state/store';
import { cellText } from '../../shared/format';

/** Cells edited in the grid and not saved: new value (null = NULL) by "row:column" on the page. */
export interface GridEdits {
  cells: Record<string, string | null>;
  /** Earlier states, for Undo (latest last). */
  history: Record<string, string | null>[];
}

export const cellKey = (r: number, c: number) => `${r}:${c}`;

const editsOf = (tabId: string) => get().gridEdits[tabId];

const put = (tabId: string, e: GridEdits | null) =>
  set((s) => {
    const { [tabId]: _old, ...rest } = s.gridEdits;
    return { gridEdits: e && Object.keys(e.cells).length + e.history.length > 0 ? { ...rest, [tabId]: e } : rest };
  });

/** The text a cell shows now, as it would be edited (null for NULL). */
export const original = (page: Page, r: number, c: number): string | null => {
  const v = page.rows[r]?.[c];
  return v === null || v === undefined ? null : cellText(v);
};

/** Sets a cell's new value; typing the old value back drops the change. */
export function setCell(tabId: string, page: Page, r: number, c: number, value: string | null) {
  const e = editsOf(tabId) ?? { cells: {}, history: [] };
  const k = cellKey(r, c);
  const was = k in e.cells ? e.cells[k] : original(page, r, c);
  if (was === value) return;
  const cells = { ...e.cells };
  if (value === original(page, r, c)) delete cells[k];
  else cells[k] = value;
  put(tabId, { cells, history: [...e.history, e.cells] });
}

/** Puts one cell back as the table has it. */
export function undoCell(tabId: string, r: number, c: number) {
  const e = editsOf(tabId);
  if (!e || !(cellKey(r, c) in e.cells)) return;
  const { [cellKey(r, c)]: _gone, ...cells } = e.cells;
  put(tabId, { cells, history: [...e.history, e.cells] });
}

/** Steps back one edit. */
export function undoLast(tabId: string) {
  const e = editsOf(tabId);
  if (!e?.history.length) return;
  put(tabId, { cells: e.history[e.history.length - 1], history: e.history.slice(0, -1) });
}

export function discardEdits(tabId: string) {
  put(tabId, null);
}

/** How many cells and rows are changed. */
export function countEdits(e: GridEdits | undefined) {
  const keys = Object.keys(e?.cells ?? {});
  return { cells: keys.length, rows: new Set(keys.map((k) => k.split(':')[0])).size };
}

export const hasEdits = (tabId: string) => countEdits(editsOf(tabId)).cells > 0;

/** One UPDATE per changed row, all saved together. */
export function editsChange(tab: Tab, page: Page): Change | null {
  const e = editsOf(tab.id);
  if (!tab.table || !e || !Object.keys(e.cells).length) return null;
  const byRow = new Map<number, { column: string; value: string | null }[]>();
  for (const [k, value] of Object.entries(e.cells)) {
    const [r, c] = k.split(':').map(Number);
    byRow.set(r, [...(byRow.get(r) ?? []), { column: page.columns[c], value }]);
  }
  const rows = [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([r, sets]) => ({ row: page.rows[r], set: sets }));
  return { kind: 'updateRows', table: tab.table, columns: page.columns, rows };
}

/** Saves every edited cell of the tab, then reloads its page. Returns whether it worked. */
export async function saveEdits(tabId: string): Promise<boolean> {
  const tab = get().tabs.find((t) => t.id === tabId);
  const page = get().pages[tabId]?.page;
  if (!tab || !page) return false;
  const change = editsChange(tab, page);
  if (!change) return true;
  try {
    const r = await api.change.apply(tab.sourceId, change);
    discardEdits(tabId);
    toast(r.note || `Saved ${r.affected} row${r.affected === 1 ? '' : 's'}`, !!r.note && r.note.includes("didn't change"));
    const { loadPage } = await import('../tabs/actions');
    await loadPage(tabId);
    return true;
  } catch (err) {
    fail(err);
    return false;
  }
}

/** Runs `then` now, or after asking to save or discard the tab's unsaved cell edits. */
export function guardEdits(tabId: string, then: () => void) {
  if (!hasEdits(tabId)) return then();
  set({ editAsk: { tabId, then } });
}
