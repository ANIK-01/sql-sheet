import { api, type Page, type TableRef, type Target } from '../../api';
import { get, patchTab, set, useApp, type Tab, type View } from '../../state/store';
import { newId } from '../../shared/format';
import { loadTables } from '../explorer/actions';
import { dropDraft, isDirty } from '../structure/draft';
import { discardEdits, guardEdits, hasEdits } from '../grid/edits';
import { forgetColumns } from '../query/checks';

const sameTable = (a?: TableRef, b?: TableRef) => !!a && !!b && a.db === b.db && a.schema === b.schema && a.name === b.name;

function freshView(): View {
  return { offset: 0, limit: get().settings.pageSize || 100, sort: null, desc: false, filter: '', columnFilters: [] };
}

function addTab(tab: Omit<Tab, 'id' | 'view'> & { view?: View }) {
  const t: Tab = { id: newId('t'), view: freshView(), ...tab };
  set((s) => ({ tabs: [...s.tabs, t], activeTab: t.id }));
  return t;
}

export function activate(id: string) {
  set({ activeTab: id });
}

export function openTable(sourceId: string, table: TableRef, title: string) {
  const existing = get().tabs.find((t) => t.kind === 'table' && t.sourceId === sourceId && sameTable(t.table, table));
  if (existing) return activate(existing.id);
  const t = addTab({ kind: 'table', sourceId, db: table.db, table, title });
  loadPage(t.id);
}

export function openDbTab(sourceId: string, db: string) {
  const existing = get().tabs.find((t) => t.kind === 'db' && t.sourceId === sourceId && t.db === db);
  if (existing) {
    activate(existing.id);
    return loadPage(existing.id);
  }
  const src = get().sources[sourceId];
  const t = addTab({ kind: 'db', sourceId, db, title: src?.info.flat ? src.info.label : db });
  loadPage(t.id);
}

const quoteFor = (driver: string, t: TableRef) => {
  if (driver === 'mysql') return '`' + t.name.replace(/`/g, '``') + '`';
  const q = (s: string) => '"' + s.replace(/"/g, '""') + '"';
  return driver === 'postgres' && t.schema && t.schema !== 'public' ? `${q(t.schema)}.${q(t.name)}` : q(t.name);
};

/** Shows a table tab's rows or its structure. */
export function setMode(id: string, mode: 'data' | 'structure') {
  guardEdits(id, () => {
    patchTab(id, { mode });
    if (mode === 'data') loadPage(id);
  });
}

/** A new query tab holding `sql`, on the source and database of tab `from`. */
export function openSqlInQueryTab(from: Tab, sql: string) {
  const n = get().tabs.filter((t) => t.kind === 'query').length + 1;
  addTab({ kind: 'query', sourceId: from.sourceId, db: from.db, title: `Query ${n}`, sql, resultId: null });
}

/** A new query tab on the current source, prefilled from the current table. */
export function openQueryTab() {
  const s = get();
  const cur = s.tabs.find((t) => t.id === s.activeTab);
  const sourceId = cur?.sourceId ?? s.sourceOrder[0];
  if (!sourceId) return false;
  const src = s.sources[sourceId];
  const db = cur?.db ?? (src?.info.flat ? 'main' : src?.dbOrder[0] ?? null);
  const sql = cur?.kind === 'table' && cur.table ? `SELECT * FROM ${quoteFor(src?.info.driver ?? '', cur.table)} LIMIT 100;` : '';
  const n = s.tabs.filter((t) => t.kind === 'query').length + 1;
  addTab({ kind: 'query', sourceId, db, title: `Query ${n}`, sql, resultId: null });
  return true;
}

/** Closes a tab. One with structure edits not applied asks first, unless `force`. */
export function closeTab(id: string, force = false) {
  if (!force && (isDirty(id) || hasEdits(id))) {
    set({ closeAsk: [id] });
    return;
  }
  dropDraft(id);
  discardEdits(id);
  set((s) => {
    const i = s.tabs.findIndex((t) => t.id === id);
    const gone = s.tabs[i];
    const closedTabs = gone ? [...s.closedTabs, { kind: gone.kind, sourceId: gone.sourceId, db: gone.db, table: gone.table, title: gone.title, sql: gone.sql }].slice(-20) : s.closedTabs;
    const tabs = s.tabs.filter((t) => t.id !== id);
    const { [id]: _gone, ...pages } = s.pages;
    const activeTab = s.activeTab === id ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null) : s.activeTab;
    return { tabs, pages, activeTab, closedTabs };
  });
}

/** Ctrl+Shift+T: opens the tab closed last again (if its connection is still open). */
export function reopenClosedTab(): boolean {
  const s = get();
  for (let i = s.closedTabs.length - 1; i >= 0; i--) {
    const t = s.closedTabs[i];
    set({ closedTabs: s.closedTabs.slice(0, i) });
    if (!s.sources[t.sourceId]) continue;
    if (t.kind === 'table' && t.table) openTable(t.sourceId, t.table, t.title);
    else if (t.kind === 'db' && t.db) openDbTab(t.sourceId, t.db);
    else if (t.kind === 'query') addTab({ kind: 'query', sourceId: t.sourceId, db: t.db, title: t.title, sql: t.sql ?? '', resultId: null });
    return true;
  }
  return false;
}

/** Ctrl+Tab and Ctrl+Shift+Tab: the next or previous tab, round the end. */
export function cycleTab(step: 1 | -1) {
  const { tabs, activeTab } = get();
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.id === activeTab);
  activate(tabs[(i + step + tabs.length) % tabs.length].id);
}

/** Alt+arrows: the previous or next page of rows. */
export function turnPage(id: string, step: 1 | -1) {
  const t = get().tabs.find((x) => x.id === id);
  const total = get().pages[id]?.page?.total ?? 0;
  if (!t || t.kind === 'db') return;
  const { offset, limit } = t.view;
  const last = Math.max(0, Math.floor((total - 1) / limit) * limit);
  const next = Math.min(last, Math.max(0, offset + step * limit));
  if (next !== offset) setView(id, { offset: next });
}

/** Closes several tabs at once (right-click menu, close-all button). */
export function closeTabs(ids: string[]) {
  const ask = ids.filter((id) => isDirty(id) || hasEdits(id));
  ids.filter((id) => !ask.includes(id)).forEach((id) => closeTab(id));
  if (ask.length) set({ closeAsk: ask });
}

/** The same table or query in a second tab, with its own filters and page. */
export function duplicateTab(id: string) {
  const t = get().tabs.find((x) => x.id === id);
  if (!t || t.kind === 'db') return;
  const { id: _id, ...rest } = t;
  const copy = addTab({ ...rest, title: t.kind === 'query' ? `${t.title} copy` : t.title, view: { ...t.view } });
  loadPage(copy.id);
}

export function closeTabsOf(sourceId: string) {
  get().tabs.filter((t) => t.sourceId === sourceId).forEach((t) => closeTab(t.id, true));
}

export function targetOf(t: Tab): Target | null {
  if (t.kind === 'table' && t.table) return { type: 'table', sourceId: t.sourceId, table: t.table };
  if (t.kind === 'query' && t.resultId) return { type: 'result', resultId: t.resultId };
  return null;
}

export function setView(id: string, patch: Partial<View>) {
  guardEdits(id, () => applyView(id, patch));
}

function applyView(id: string, patch: Partial<View>) {
  const t = get().tabs.find((x) => x.id === id);
  if (!t) return;
  // the column search only hides columns, unless a row filter searches them
  const onlyColumns = Object.keys(patch).every((k) => k === 'columnSearch') && !t.view.filter.trim();
  if (onlyColumns) return patchTab(id, { view: { ...t.view, ...patch } });
  const resetOffset = 'filter' in patch || 'columnFilters' in patch || 'sort' in patch || 'desc' in patch || 'limit' in patch || 'columnSearch' in patch;
  patchTab(id, { view: { ...t.view, ...(resetOffset ? { offset: 0 } : {}), ...patch } });
  loadPage(id);
}

/** The database overview: its tables as rows, filtered and sorted in place. */
function overview(t: Tab): { page: Page; refs: TableRef[] } | null {
  const node = t.db ? get().sources[t.sourceId]?.dbs?.[t.db] : null;
  if (!node?.tables) return null;
  const f = t.view.filter.trim().toLowerCase();
  let list = node.tables.filter((x) => !f || x.label.toLowerCase().includes(f));
  const key = t.view.sort;
  if (key) {
    const m = t.view.desc ? -1 : 1;
    list = [...list].sort((a, b) =>
      key === 'rows' ? m * ((a.rows ?? -1) - (b.rows ?? -1)) : m * String(key === 'type' ? a.kind : a.label).localeCompare(String(key === 'type' ? b.kind : b.label), undefined, { numeric: true }),
    );
  }
  const slice = list.slice(t.view.offset, t.view.offset + t.view.limit);
  return {
    page: {
      columns: ['table', 'type', 'rows'],
      types: ['', '', node.tables.some((x) => x.approx) ? 'estimated' : ''],
      rows: slice.map((x) => [x.label, x.kind, x.rows === null ? null : x.rows]),
      total: list.length,
    },
    refs: slice.map((x) => x.table),
  };
}

/** Reloads what a tab shows, as it is in the database now; filters, sort and page stay. */
export function refreshTab(id: string) {
  guardEdits(id, () => void reload(id));
}

async function reload(id: string) {
  const t = get().tabs.find((x) => x.id === id);
  if (!t) return;
  await api.browse.refresh(t.sourceId).catch(() => undefined);
  forgetColumns();
  const dbKey = t.kind === 'db' ? t.db : t.kind === 'table' ? (t.table?.db ?? 'main') : null;
  if (dbKey) await loadTables(t.sourceId, dbKey); // row counts in the sidebar too
  await loadPage(id);
}

const latest: Record<string, number> = {};

/** Loads the visible page of a tab. Answers to older requests are ignored. */
export async function loadPage(id: string) {
  const t = get().tabs.find((x) => x.id === id);
  if (!t) return;
  if (t.kind === 'db') {
    const o = overview(t);
    set((s) => ({ pages: { ...s.pages, [id]: { page: o?.page ?? null, refs: o?.refs, numeric: [false, false, true], loading: !o } } }));
    return;
  }
  const target = targetOf(t);
  if (!target) {
    set((s) => ({ pages: { ...s.pages, [id]: { page: null, loading: false } } }));
    return;
  }
  const req = (latest[id] = (latest[id] ?? 0) + 1);
  set((s) => ({ pages: { ...s.pages, [id]: { ...(s.pages[id] ?? { page: null }), loading: true, error: undefined } } }));
  try {
    let page = await api.browse.page(target, t.view);
    if (page.total > 0 && t.view.offset >= page.total) {
      const offset = Math.floor((page.total - 1) / t.view.limit) * t.view.limit;
      patchTab(id, { view: { ...t.view, offset } });
      page = await api.browse.page(target, { ...t.view, offset });
    }
    if (latest[id] === req) set((s) => ({ pages: { ...s.pages, [id]: { page, loading: false } } }));
  } catch (e) {
    if (latest[id] === req) set((s) => ({ pages: { ...s.pages, [id]: { page: null, loading: false, error: (e as Error).message } } }));
  }
}

/** Refresh database overview tabs when their table list arrives. */
useApp.subscribe((s, prev) => {
  if (s.sources === prev.sources) return;
  s.tabs.filter((t) => t.kind === 'db' && s.pages[t.id]?.loading).forEach((t) => loadPage(t.id));
});
