import { get, set, type Tab } from '../../state/store';

/** Grids of tables, views and query results can have rows ticked. */
export const canTick = (t: Tab) => (t.kind === 'table' && !!t.table) || (t.kind === 'query' && !!t.resultId);

/** Ticked rows of a tab (indexes into its current page). */
export const pickedOf = (tabId: string) => get().selection[tabId] ?? [];

export function setPicked(tabId: string, rows: number[]) {
  set((s) => ({ selection: { ...s.selection, [tabId]: rows } }));
}

export const clearPicked = (tabId: string) => setPicked(tabId, []);

/** Click ticks or unticks one row; Shift+click ticks everything from the last click. */
export function togglePicked(tabId: string, row: number, range: boolean, last: number | null) {
  const cur = new Set(pickedOf(tabId));
  if (range && last !== null) {
    const [a, b] = last < row ? [last, row] : [row, last];
    for (let i = a; i <= b; i++) cur.add(i);
  } else if (cur.has(row)) cur.delete(row);
  else cur.add(row);
  setPicked(tabId, [...cur].sort((x, y) => x - y));
}
