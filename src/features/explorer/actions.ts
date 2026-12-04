import { api, type SourceInfo } from '../../api';
import { fail, get, patchDb, patchSource, set, toast } from '../../state/store';
import { closeTabsOf, openDbTab } from '../tabs/actions';

export async function refreshSaved() {
  const [saved, recent] = await Promise.all([api.connections.list(), api.files.recent()]);
  set({ saved, recent });
}

/** Adds an opened connection or file to the sidebar and loads its databases. */
export async function addSource(info: SourceInfo) {
  set((s) => ({
    sources: { ...s.sources, [info.id]: { info, open: true, dbs: null, dbOrder: [] } },
    sourceOrder: [...s.sourceOrder, info.id],
    savedToSource: info.savedId ? { ...s.savedToSource, [info.savedId]: info.id } : s.savedToSource,
  }));
  await loadDatabases(info.id);
}

export async function loadDatabases(sourceId: string) {
  try {
    const names = await api.browse.databases(sourceId);
    const dbs = Object.fromEntries(names.map((n) => [n, { open: false, tables: null }]));
    patchSource(sourceId, { dbs, dbOrder: names });
    if (names.length === 1) {
      patchDb(sourceId, names[0], { open: true });
      await loadTables(sourceId, names[0]);
    }
  } catch (e) {
    patchSource(sourceId, { dbs: {}, dbOrder: [] });
    fail(e);
  }
}

export async function loadTables(sourceId: string, db: string) {
  patchDb(sourceId, db, { loading: true });
  try {
    patchDb(sourceId, db, { tables: await api.browse.tables(sourceId, db), loading: false });
  } catch (e) {
    patchDb(sourceId, db, { tables: [], loading: false });
    fail(e);
  }
}

/** Loads the table lists of every database not loaded yet, so the table search finds them. */
export async function loadAllTables() {
  const { sources } = get();
  for (const [id, src] of Object.entries(sources)) {
    for (const db of src.dbOrder) {
      const node = get().sources[id]?.dbs?.[db];
      if (node && !node.tables && !node.loading) await loadTables(id, db);
    }
  }
}

export function toggleSource(id: string) {
  const s = get().sources[id];
  if (s) patchSource(id, { open: !s.open });
}

export function toggleDb(sourceId: string, db: string) {
  const node = get().sources[sourceId]?.dbs?.[db];
  if (!node) return;
  patchDb(sourceId, db, { open: !node.open });
  if (!node.open && !node.tables) loadTables(sourceId, db);
}

/** Clicking a database (or a file) opens its overview and expands it. */
export function openDatabase(sourceId: string, db: string) {
  const node = get().sources[sourceId]?.dbs?.[db];
  if (node) {
    patchDb(sourceId, db, { open: true });
    if (!node.tables && !node.loading) loadTables(sourceId, db);
  }
  patchSource(sourceId, { open: true });
  openDbTab(sourceId, db);
}

export async function connectSaved(savedId: string) {
  const c = get().saved.find((x) => x.id === savedId);
  toast(`Connecting to ${c?.name || c?.host || 'server'}…`);
  try {
    const info = await api.connections.open(savedId);
    await addSource(info);
    toast(`Connected · ${info.version}${info.viaSsh ? ' · via SSH' : ''}`);
  } catch (e) {
    fail(e);
  }
}

export async function closeSource(sourceId: string) {
  await api.connections.close(sourceId).catch(() => {});
  closeTabsOf(sourceId);
  set((s) => {
    const { [sourceId]: gone, ...rest } = s.sources;
    const savedToSource = Object.fromEntries(Object.entries(s.savedToSource).filter(([, v]) => v !== sourceId));
    return { sources: rest, sourceOrder: s.sourceOrder.filter((x) => x !== sourceId), savedToSource, ...(gone ? {} : {}) };
  });
  refreshSaved().catch(() => {});
}

export async function deleteSaved(id: string) {
  try {
    await api.connections.remove(id);
    await refreshSaved();
  } catch (e) {
    fail(e);
  }
}
