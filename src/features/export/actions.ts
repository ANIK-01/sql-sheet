import { save, open } from '@tauri-apps/plugin-dialog';
import { api } from '../../api';
import { activeTab, fail, get, toast, type Tab } from '../../state/store';
import { fmt, safeName } from '../../shared/format';
import { targetOf } from '../tabs/actions';

const FILTERS = {
  csv: { name: 'CSV', extensions: ['csv'] },
  xlsx: { name: 'Excel workbook', extensions: ['xlsx'] },
  sql: { name: 'SQL file', extensions: ['sql'] },
};

/** Exports what the current tab shows (all rows, same sort and filter) to CSV, XLSX or SQL INSERTs. */
export async function exportView(format: 'csv' | 'xlsx' | 'sql') {
  const t = activeTab();
  const target = t && targetOf(t);
  if (!t || !target) return toast('Open a table or run a query first.', true);
  const name = t.kind === 'query' ? 'query_result' : t.title;
  const path = await save({
    title: `Export as ${format.toUpperCase()}`,
    defaultPath: `${safeName(name)}.${format}`,
    filters: [FILTERS[format]],
  }).catch(fail);
  if (!path) return;
  toast('Exporting…');
  try {
    const r = format === 'sql' ? await api.export.viewSql(t.sourceId, target, t.view, path, safeName(name)) : await api.export.view(target, t.view, path, safeName(name));
    toast(`Saved ${fmt(r.rows)} rows to ${r.path}`);
  } catch (e) {
    fail(e);
  }
}

/** Only the ticked rows of the page on screen, to CSV, XLSX or SQL INSERTs. */
export async function exportPicked(t: Tab, format: 'csv' | 'xlsx' | 'sql') {
  const target = targetOf(t);
  const rows = get().selection[t.id] ?? [];
  if (!target || !rows.length) return;
  const name = t.kind === 'query' ? 'query_result' : t.title;
  const path = await save({ title: `Export ${rows.length} row(s) as ${format.toUpperCase()}`, defaultPath: `${safeName(name)}_rows.${format}`, filters: [FILTERS[format]] }).catch(fail);
  if (!path) return;
  const view = { ...t.view, pick: { offset: t.view.offset, limit: t.view.limit, rows } };
  try {
    const r = format === 'sql' ? await api.export.viewSql(t.sourceId, target, view, path, safeName(name)) : await api.export.view(target, view, path, safeName(name));
    toast(`Saved ${fmt(r.rows)} rows to ${r.path}`);
  } catch (e) {
    fail(e);
  }
}

/** Every table of the current database: one workbook (a sheet per table) or a folder of CSVs. */
export async function exportDatabase(format: 'xlsx' | 'csv') {
  const t = activeTab();
  if (!t) return toast('Open a table or database first.', true);
  const src = get().sources[t.sourceId];
  const db = t.db ?? 'main';
  const base = safeName(src?.info.flat ? src.info.label.replace(/\.[^.]+$/, '') : db);
  const path =
    format === 'xlsx'
      ? await save({ title: 'Export all tables to one workbook', defaultPath: `${base}.xlsx`, filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }] }).catch(fail)
      : await open({ title: 'Choose a folder for the CSV files', directory: true }).catch(fail);
  if (!path || Array.isArray(path)) return;
  toast('Exporting all tables…');
  try {
    const r = await api.export.database(t.sourceId, db, path);
    toast(`Saved ${r.tables} table(s), ${fmt(r.rows)} rows to ${r.path}`);
  } catch (e) {
    fail(e);
  }
}

/** The page on screen, tab-separated, ready to paste into Excel or Google Sheets. */
export async function copyPage() {
  const t = activeTab();
  const target = t && targetOf(t);
  if (!t || !target) return toast('Nothing to copy yet.', true);
  try {
    const text = await api.browse.copyPage(target, t.view);
    await navigator.clipboard.writeText(text);
    toast(`Copied ${fmt(text.split('\n').length - 1)} rows. Paste into Excel or Google Sheets.`);
  } catch (e) {
    fail(e);
  }
}
