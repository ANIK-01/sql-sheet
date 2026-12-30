// App state (zustand). Only state and simple setters live here; each feature keeps its own
// async actions in features/<name>/actions.ts.
import { create } from 'zustand';
import type { Change, ColumnFilter, DriverInfo, Page, Progress, RecentFile, SavedConnection, Settings, SourceInfo, TableInfo, TableRef } from '../api';

export interface DbNode {
  open: boolean;
  tables: TableInfo[] | null;
  loading?: boolean;
}

export interface SourceNode {
  info: SourceInfo;
  open: boolean;
  dbs: Record<string, DbNode> | null;
  dbOrder: string[];
}

export type TabKind = 'table' | 'query' | 'db';

export interface View {
  offset: number;
  limit: number;
  sort: string | null;
  desc: boolean;
  filter: string;
  /** Shows only the columns whose name contains this text; the row filter then searches only those. */
  columnSearch?: string;
  columnFilters: ColumnFilter[];
}

export interface Tab {
  id: string;
  kind: TabKind;
  sourceId: string;
  db: string | null;
  table?: TableRef;
  title: string;
  sql?: string;
  /** The SQL that produced the current result (the editor may have changed since). */
  ranSql?: string;
  /** Query tabs: share of the height the editor takes (0–1), and a side given the full height. */
  editorShare?: number;
  fold?: 'editor' | 'results' | null;
  resultId?: string | null;
  /** Message instead of a grid (e.g. "3 row(s) affected"). */
  message?: string;
  note?: string;
  ms?: number;
  view: View;
  widths?: Record<string, number>;
  /** Columns hidden from view (right-click a header). Exports still include them. */
  hidden?: string[];
  /** Table tabs: rows (data) or columns and keys (structure). */
  mode?: 'data' | 'structure';
}

export interface PageState {
  page: Page | null;
  loading: boolean;
  error?: string;
  /** For the database overview: which row opens which table. */
  refs?: TableRef[];
  /** Columns to right-align, when the page itself can't tell. */
  numeric?: boolean[];
}

export interface Toast {
  id: number;
  text: string;
  error?: boolean;
}

export interface ImportJob {
  id: string;
  file: string;
  progress: Progress | null;
}

/** One line of a pop-up menu (the sidebar's ⋯ and right-click). */
export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  /** A line drawn above this item. */
  divider?: boolean;
  /** A small title above this item, starting a group. */
  heading?: string;
  /** Its keyboard shortcut, shown on the right. */
  keys?: string;
  onClick: () => void;
}

/** A change waiting for the person to confirm it, with its SQL shown first. */
export interface ConfirmState {
  sourceId: string;
  change: Change;
  title: string;
  /** What will be lost, in red. */
  warning: string;
  /** The text to type before the button works (a name or a count), or null for one click. */
  typeToConfirm: string | null;
  button: string;
  /** The toast afterwards; {n} is replaced by the rows affected. */
  done: string;
  /** Run after it's done, to refresh what changed. */
  after?: (affected: number) => void;
}

/** A newer release found by the updater, and how far installing it has got. */
export interface UpdateState {
  version: string;
  current: string;
  notes: string;
  phase: 'available' | 'downloading' | 'installing' | 'failed';
  done: number;
  total: number | null;
  error?: string;
}

export interface ConnDialogState {
  editing?: SavedConnection;
  driver?: string;
}

interface AppState {
  drivers: DriverInfo[];
  saved: SavedConnection[];
  recent: RecentFile[];
  settings: Settings;
  sources: Record<string, SourceNode>;
  sourceOrder: string[];
  /** saved connection id -> open source id */
  savedToSource: Record<string, string>;
  tabs: Tab[];
  activeTab: string | null;
  pages: Record<string, PageState>;
  toasts: Toast[];
  importJob: ImportJob | null;
  /** Top sidebar search: servers, databases and files by name. */
  sidebarSearch: string;
  /** Table filter of each opened database, by "sourceId|db". */
  tableFilters: Record<string, string>;
  connDialog: ConnDialogState | null;
  update: UpdateState | null;
  /** The column filter box that is open, under its header or chip. */
  colFilter: { tabId: string; column: string; x: number; y: number } | null;
  /** The tab whose Add row form is open. */
  addRow: string | null;
  menu: { x: number; y: number; items: MenuItem[] } | null;
  /** The block of cells selected in the active grid, for the status bar. */
  gridStats: { tabId: string; cells: number; nums: number; sum: number } | null;
  /** Ctrl+P: go to any table. */
  quickOpen: boolean;
  /** Favourite databases and tables, per saved connection or file. */
  favs: import('../features/explorer/favourites').Favs;
  /** F1 or Ctrl+/: the list of keyboard shortcuts. */
  keysHelp: boolean;
  /** Tabs closed lately, newest last, for Ctrl+Shift+T. */
  closedTabs: Pick<Tab, 'kind' | 'sourceId' | 'db' | 'table' | 'title' | 'sql'>[];
  confirm: ConfirmState | null;
  /** Server (source id) whose New database form is open. */
  newDb: string | null;
  /** Where the Create table form adds the table. */
  newTable: { sourceId: string; db: string } | null;
  /** Where Import SQL file runs the file. */
  sqlImport: { sourceId: string; db: string; path: string } | null;
  /** Export as SQL: a database, or one table of it (`only`). */
  sqlDump: { sourceId: string; db: string; only?: TableRef } | null;
  /** Structure edits not applied yet, by tab. */
  structureDrafts: Record<string, import('../features/structure/draft').Draft>;
  /** Tabs waiting to close that have unsaved edits: ask first. */
  closeAsk: string[] | null;
  /** Cells edited in the grid and not saved yet, by tab. */
  gridEdits: Record<string, import('../features/grid/edits').GridEdits>;
  /** Paging, sorting, filtering or refreshing a tab with unsaved cell edits: ask first. */
  editAsk: { tabId: string; then: () => void } | null;
  /** Ticked rows (indexes into the current page), by tab. */
  selection: Record<string, number[]>;
  /** The cell popup. `edit` is set when the cell belongs to a table and can be changed. */
  cell: {
    title: string;
    text: string;
    meta: string;
    edit?: { tabId: string; columns: string[]; row: unknown[]; column: string; value: string | null };
  } | null;
}

export const useApp = create<AppState>(() => ({
  drivers: [],
  saved: [],
  recent: [],
  settings: { theme: 'system', tempDir: '', pageSize: 100, accent: 'blue', zebra: false, compact: false },
  sources: {},
  sourceOrder: [],
  savedToSource: {},
  tabs: [],
  activeTab: null,
  pages: {},
  toasts: [],
  importJob: null,
  sidebarSearch: '',
  tableFilters: {},
  connDialog: null,
  update: null,
  colFilter: null,
  addRow: null,
  menu: null,
  gridStats: null,
  quickOpen: false,
  favs: {},
  keysHelp: false,
  closedTabs: [],
  confirm: null,
  newDb: null,
  newTable: null,
  selection: {},
  structureDrafts: {},
  closeAsk: null,
  gridEdits: {},
  editAsk: null,
  sqlImport: null,
  sqlDump: null,
  cell: null,
}));

export const get = useApp.getState;
export const set = useApp.setState;

export const activeTab = () => {
  const s = get();
  return s.tabs.find((t) => t.id === s.activeTab) ?? null;
};

export function patchTab(id: string, patch: Partial<Tab>) {
  set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
}

export function patchSource(id: string, patch: Partial<SourceNode>) {
  set((s) => (s.sources[id] ? { sources: { ...s.sources, [id]: { ...s.sources[id], ...patch } } } : {}));
}

export function patchDb(sourceId: string, db: string, patch: Partial<DbNode>) {
  set((s) => {
    const src = s.sources[sourceId];
    if (!src?.dbs?.[db]) return {};
    return { sources: { ...s.sources, [sourceId]: { ...src, dbs: { ...src.dbs, [db]: { ...src.dbs[db], ...patch } } } } };
  });
}

let toastSeq = 0;
export function toast(text: string, error = false) {
  const id = ++toastSeq;
  set((s) => ({ toasts: [...s.toasts, { id, text, error }] }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), error ? 7000 : 3500);
}

export const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), true);
