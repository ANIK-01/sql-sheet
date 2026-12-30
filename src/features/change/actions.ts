import type { SavedConnection, TableInfo, TableRef } from '../../api';
import { get, patchDb, set, type MenuItem, type Tab } from '../../state/store';
import { fmt } from '../../shared/format';
import { closeTab, loadPage, openTable } from '../tabs/actions';
import { closeSource, connectSaved, deleteSaved, loadDatabases, loadTables } from '../explorer/actions';
import { forgetColumns } from '../query/complete';
import { pickSqlToImport } from './ImportSqlDialog';

const sameTable = (a?: TableRef, b?: TableRef) =>
  !!a && !!b && a.name === b.name && (a.schema ?? null) === (b.schema ?? null) && (a.db ?? null) === (b.db ?? null);

/** Servers that can hold several databases (SQLite files can't). */
export function canCreateDatabase(sourceId: string) {
  const s = get().sources[sourceId];
  return !!s && s.info.kind === 'server' && !s.info.flat && ['mysql', 'postgres'].includes(s.info.driver);
}

/** Tables (not views) of databases you can change. */
export function canChangeTable(t: TableInfo) {
  return t.kind !== 'view';
}

const tabsOf = (pred: (t: Tab) => boolean) => get().tabs.filter(pred);

// ── refresh after a change ────────────────────────────────────────────────

async function afterTableChange(sourceId: string, table: TableRef, dbKey: string) {
  forgetColumns(sourceId);
  for (const t of tabsOf((t) => t.sourceId === sourceId && sameTable(t.table, table))) loadPage(t.id);
  set((s) => ({ selection: Object.fromEntries(Object.entries(s.selection).filter(([id]) => !s.tabs.some((t) => t.id === id && sameTable(t.table, table)))) }));
  await loadTables(sourceId, dbKey);
}

// ── asks (each opens the confirm dialog) ─────────────────────────────────

export function askDropTable(sourceId: string, dbKey: string, info: TableInfo) {
  set({
    confirm: {
      sourceId,
      change: { kind: 'dropTable', table: info.table },
      title: `Delete table ${info.label}?`,
      warning: `Deletes the table ${info.label}${info.rows ? ` and all ${info.approx ? 'about ' : ''}${fmt(info.rows)} rows` : ' and all its rows'}. This can't be undone.`,
      typeToConfirm: info.table.name,
      button: 'Delete table',
      done: `Table ${info.label} deleted`,
      after: async () => {
        for (const t of tabsOf((t) => t.sourceId === sourceId && sameTable(t.table, info.table))) closeTab(t.id);
        await loadTables(sourceId, dbKey);
      },
    },
  });
}

export function askEmptyTable(sourceId: string, dbKey: string, info: TableInfo) {
  set({
    confirm: {
      sourceId,
      change: { kind: 'emptyTable', table: info.table },
      title: `Empty table ${info.label}?`,
      warning: `Deletes every row${info.rows ? ` (${info.approx ? 'about ' : ''}${fmt(info.rows)})` : ''} but keeps the table and its columns. This can't be undone.`,
      typeToConfirm: info.table.name,
      button: 'Empty table',
      done: `Table ${info.label} emptied`,
      after: () => afterTableChange(sourceId, info.table, dbKey),
    },
  });
}

export function askDropDatabase(sourceId: string, db: string) {
  const tables = get().sources[sourceId]?.dbs?.[db]?.tables;
  set({
    confirm: {
      sourceId,
      change: { kind: 'dropDatabase', name: db },
      title: `Delete database ${db}?`,
      warning: `Deletes the database ${db}${tables ? ` with its ${tables.length} table${tables.length === 1 ? '' : 's'}` : ' with all its tables'} and all their rows. This can't be undone.`,
      typeToConfirm: db,
      button: 'Delete database',
      done: `Database ${db} deleted`,
      after: async () => {
        for (const t of tabsOf((t) => t.sourceId === sourceId && t.db === db)) closeTab(t.id);
        await loadDatabases(sourceId);
      },
    },
  });
}

/** Ticked rows of a table tab. */
export function askDeleteRows(tab: Tab) {
  const page = get().pages[tab.id]?.page;
  const picked = (get().selection[tab.id] ?? []).filter((i) => page && i < page.rows.length);
  if (!page || !tab.table || !picked.length) return;
  const n = picked.length;
  set({
    confirm: {
      sourceId: tab.sourceId,
      change: { kind: 'deleteRows', table: tab.table, columns: page.columns, rows: picked.map((i) => page.rows[i]) },
      title: `Delete ${n} row${n === 1 ? '' : 's'} from ${tab.title}?`,
      warning: `Deletes the ${n} ticked row${n === 1 ? '' : 's'}. This can't be undone.`,
      typeToConfirm: null,
      button: `Delete ${n} row${n === 1 ? '' : 's'}`,
      done: '{n} rows deleted',
      after: () => afterTableChange(tab.sourceId, tab.table!, tab.table!.db ?? 'main'),
    },
  });
}

/** Every row matching the tab's filters. The count is typed to confirm. */
export function askDeleteMatching(tab: Tab, matching: number) {
  if (!tab.table) return;
  set({
    confirm: {
      sourceId: tab.sourceId,
      change: { kind: 'deleteMatching', table: tab.table, request: tab.view },
      title: `Delete ${fmt(matching)} matching rows?`,
      warning: `Deletes every row of ${tab.title} that matches the current filters: ${fmt(matching)} row${matching === 1 ? '' : 's'}. This can't be undone.`,
      typeToConfirm: String(matching),
      button: `Delete ${fmt(matching)} rows`,
      done: '{n} rows deleted',
      after: () => afterTableChange(tab.sourceId, tab.table!, tab.table!.db ?? 'main'),
    },
  });
}

/** After Create table: show it in the sidebar and open it. */
export async function openCreatedTable(sourceId: string, dbKey: string, table: TableRef) {
  await loadTables(sourceId, dbKey);
  const info = get().sources[sourceId]?.dbs?.[dbKey]?.tables?.find((t) => t.table.name === table.name && (t.table.schema ?? null) === (table.schema ?? null));
  openTable(sourceId, info?.table ?? table, info?.label ?? table.name);
}

/** After New database: show it, open it, ready for its first table. */
export async function openCreatedDatabase(sourceId: string, db: string) {
  await loadDatabases(sourceId);
  patchDb(sourceId, db, { open: true });
  await loadTables(sourceId, db);
}

// ── menus ────────────────────────────────────────────────────────────────

export function serverMenu(c: SavedConnection, sourceId: string | undefined): MenuItem[] {
  const edit: MenuItem = { label: 'Edit connection', icon: 'edit', onClick: () => set({ connDialog: { editing: c } }) };
  if (!sourceId) {
    return [
      { label: 'Connect', icon: 'plug', onClick: () => connectSaved(c.id) },
      edit,
      { label: 'Remove saved connection', icon: 'trash', danger: true, divider: true, onClick: () => confirm(`Remove the saved connection "${c.name}"?`) && deleteSaved(c.id) },
    ];
  }
  return [
    { label: 'Refresh', icon: 'refresh', onClick: () => loadDatabases(sourceId) },
    edit,
    { label: 'Disconnect', icon: 'x', divider: true, onClick: () => closeSource(sourceId) },
  ];
}

export function databaseMenu(sourceId: string, db: string): MenuItem[] {
  const items: MenuItem[] = [
    { label: 'Refresh', icon: 'refresh', onClick: () => loadTables(sourceId, db) },
    { label: 'Import SQL file…', icon: 'fileImport', onClick: () => pickSqlToImport(sourceId, db) },
    { label: 'Export as SQL…', icon: 'fileExport', onClick: () => set({ sqlDump: { sourceId, db } }) },
  ];
  if (canCreateDatabase(sourceId)) items.push({ label: 'Delete database…', icon: 'trash', danger: true, divider: true, onClick: () => askDropDatabase(sourceId, db) });
  return items;
}

export function tableMenu(sourceId: string, dbKey: string, info: TableInfo): MenuItem[] {
  const items: MenuItem[] = [
    { label: 'Refresh', icon: 'refresh', onClick: () => afterTableChange(sourceId, info.table, dbKey) },
    { label: 'Export as SQL…', icon: 'fileExport', onClick: () => set({ sqlDump: { sourceId, db: dbKey, only: info.table } }) },
  ];
  if (canChangeTable(info)) {
    items.push({ label: 'Empty table…', icon: 'eraser', danger: true, divider: true, onClick: () => askEmptyTable(sourceId, dbKey, info) });
    items.push({ label: 'Delete table…', icon: 'trash', danger: true, onClick: () => askDropTable(sourceId, dbKey, info) });
  }
  return items;
}

export function fileMenu(sourceId: string): MenuItem[] {
  return [
    { label: 'Refresh', icon: 'refresh', onClick: () => loadTables(sourceId, 'main') },
    { label: 'Import SQL file…', icon: 'fileImport', onClick: () => pickSqlToImport(sourceId, 'main') },
    { label: 'Export as SQL…', icon: 'fileExport', onClick: () => set({ sqlDump: { sourceId, db: 'main' } }) },
    { label: 'Close file', icon: 'x', divider: true, onClick: () => closeSource(sourceId) },
  ];
}
