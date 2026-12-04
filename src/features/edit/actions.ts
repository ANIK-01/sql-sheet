import { api, type CellValue, type Column } from '../../api';
import { get, set, toast, type Tab } from '../../state/store';
import { loadTables } from '../explorer/actions';
import { loadPage } from '../tabs/actions';

/** Tables can take new rows; views and query results can't. */
export function canAddRow(t: Tab): boolean {
  if (t.kind !== 'table' || !t.table) return false;
  const src = get().sources[t.sourceId];
  const info = Object.values(src?.dbs ?? {})
    .flatMap((d) => d.tables ?? [])
    .find((x) => x.table.name === t.table!.name && (x.table.schema ?? null) === (t.table!.schema ?? null) && (x.table.db ?? null) === (t.table!.db ?? null));
  return info?.kind !== 'view';
}

/** What one field of the form holds. */
export type FieldMode = 'value' | 'null' | 'default';
export interface Field {
  mode: FieldMode;
  text: string;
}

const NUMERIC = /int|dec|numeric|float|double|real|serial|number/i;
export const isNumericType = (t: string) => NUMERIC.test(t) && !/interval|point/i.test(t);
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** Starting state: automatic and default columns use their default, nullable ones NULL. */
export function initialField(c: Column): Field {
  if (c.auto || c.default !== null) return { mode: 'default', text: '' };
  if (c.nullable) return { mode: 'null', text: '' };
  return { mode: 'value', text: '' };
}

/** The columns to send: defaults are left out. */
export function toValues(cols: Column[], fields: Record<string, Field>): CellValue[] {
  return cols
    .filter((c) => fields[c.name]?.mode !== 'default')
    .map((c) => ({ column: c.name, value: fields[c.name]?.mode === 'null' ? null : (fields[c.name]?.text ?? '') }));
}

/** Problems to show next to fields before inserting. */
export function check(cols: Column[], fields: Record<string, Field>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const c of cols) {
    const f = fields[c.name];
    if (!f || f.mode !== 'value') continue;
    if (isNumericType(c.typeName) && f.text.trim() === '') errors[c.name] = 'Enter a number, or choose NULL.';
    else if (isNumericType(c.typeName) && !NUMBER.test(f.text.trim())) errors[c.name] = 'Enter a number, like 42 or 9.99.';
  }
  return errors;
}

export async function insertRow(tabId: string, cols: Column[], fields: Record<string, Field>): Promise<boolean> {
  const t = get().tabs.find((x) => x.id === tabId);
  if (!t?.table) return false;
  try {
    const r = await api.edit.insertRow(t.sourceId, t.table, toValues(cols, fields));
    toast(r.note ? `Row added. ${r.note}` : 'Row added');
    set({ addRow: null });
    loadPage(tabId);
    const db = t.table.db ?? 'main';
    if (get().sources[t.sourceId]?.dbs?.[db]?.tables) loadTables(t.sourceId, db); // row counts
    return true;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
    return false;
  }
}
