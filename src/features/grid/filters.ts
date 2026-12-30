import type { ColumnFilter, FilterOp } from '../../api';
import { api } from '../../api';
import { get, set, toast } from '../../state/store';
import { setView, targetOf } from '../tabs/actions';

/** Every condition, in menu order: label in the menu, symbol on the chip, values it takes. */
export const OPS: { op: FilterOp; label: string; chip: string; values: 0 | 1 | 2; list?: true }[] = [
  { op: 'contains', label: 'Contains', chip: 'contains', values: 1 },
  { op: 'notContains', label: 'Does not contain', chip: 'not contains', values: 1 },
  { op: 'startsWith', label: 'Starts with', chip: 'starts with', values: 1 },
  { op: 'endsWith', label: 'Ends with', chip: 'ends with', values: 1 },
  { op: 'equals', label: 'Equals  =', chip: '=', values: 1 },
  { op: 'notEquals', label: 'Not equal  ≠', chip: '≠', values: 1 },
  { op: 'gt', label: 'Greater than  >', chip: '>', values: 1 },
  { op: 'gte', label: 'At least  ≥', chip: '≥', values: 1 },
  { op: 'lt', label: 'Less than  <', chip: '<', values: 1 },
  { op: 'lte', label: 'At most  ≤', chip: '≤', values: 1 },
  { op: 'between', label: 'Between', chip: 'between', values: 2 },
  { op: 'in', label: 'Is one of  (IN)', chip: 'in', values: 1, list: true },
  { op: 'notIn', label: 'Is not one of  (NOT IN)', chip: 'not in', values: 1, list: true },
  { op: 'empty', label: 'Is empty', chip: 'is empty', values: 0 },
  { op: 'notEmpty', label: 'Is not empty', chip: 'is not empty', values: 0 },
  { op: 'isNull', label: 'Is NULL', chip: 'is NULL', values: 0 },
  { op: 'notNull', label: 'Is not NULL', chip: 'is not NULL', values: 0 },
];

export const opInfo = (op: FilterOp) => OPS.find((o) => o.op === op) ?? OPS[0];

/** The values of IN and NOT IN: one per line, blanks skipped, each once. */
export const listValues = (value: string) => [...new Set(value.split(/\r?\n/).filter((v) => v.trim() !== ''))];

export function chipText(f: ColumnFilter) {
  const o = opInfo(f.op);
  if (o.list) {
    const vals = listValues(f.value);
    const shown = vals.slice(0, 3).join(', ');
    return `${f.column} ${o.chip} (${shown}${vals.length > 3 ? `, +${vals.length - 3} more` : ''})`;
  }
  if (o.values === 0) return `${f.column} ${o.chip}`;
  if (o.values === 2) return `${f.column} ${o.chip} ${f.value} and ${f.value2}`;
  return `${f.column} ${o.chip} ${f.value === '' ? "''" : f.value}`;
}

const tabOf = (id: string) => get().tabs.find((t) => t.id === id);

/** Sets (or with null, removes) the filter on one column. One filter per column. */
export function setColumnFilter(tabId: string, column: string, f: ColumnFilter | null) {
  const t = tabOf(tabId);
  if (!t) return;
  const rest = t.view.columnFilters.filter((x) => x.column !== column);
  setView(tabId, { columnFilters: f ? [...rest, f] : rest });
}

export function clearColumnFilters(tabId: string) {
  setView(tabId, { columnFilters: [] });
}

export function openFilterBox(tabId: string, column: string, anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  set({ colFilter: { tabId, column, x: Math.min(r.left, window.innerWidth - 300), y: r.bottom + 4 } });
}

/** The current view (filters and sort) as SQL, on the clipboard. */
export async function copyViewSql(tabId: string) {
  const t = tabOf(tabId);
  const target = t && targetOf(t);
  if (!t || !target) return toast('Open a table or run a query first.', true);
  try {
    const query = t.kind === 'query' ? { sourceId: t.sourceId, sql: t.ranSql ?? t.sql ?? '' } : null;
    const sql = await api.browse.viewSql(target, t.view, query);
    await navigator.clipboard.writeText(sql);
    toast('SQL copied');
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
  }
}
