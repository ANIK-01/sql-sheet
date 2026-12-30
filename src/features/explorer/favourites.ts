import { get, set, toast, type MenuItem } from '../../state/store';
import type { TableInfo } from '../../api';
import { openTable } from '../tabs/actions';
import { connectSaved, loadTables, openDatabase } from './actions';

/**
 * Favourite databases and tables, kept per saved connection (or per file path) in local storage.
 * An entry is `d:<db>` for a database or `t:<db>\u0001<table label>` for a table.
 */
const KEY = 'sqlsheet.favourites';
export type Favs = Record<string, string[]>;

export function loadFavs(): Favs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function save(f: Favs) {
  set({ favs: f });
  try {
    localStorage.setItem(KEY, JSON.stringify(f));
  } catch {
    /* storage may be unavailable */
  }
}

export const dbEntry = (db: string) => `d:${db}`;
export const tableEntry = (db: string, label: string) => `t:${db}\u0001${label}`;
export function parseEntry(e: string): { db: string; table?: string } {
  if (e.startsWith('d:')) return { db: e.slice(2) };
  const [db, table] = e.slice(2).split('\u0001');
  return { db, table };
}

/** Who a source's favourites belong to: its saved connection, or its file. */
export function ownerOf(sourceId: string): string | null {
  const info = get().sources[sourceId]?.info;
  if (!info) return null;
  return info.savedId ? `c:${info.savedId}` : info.file ? `f:${info.file}` : null;
}

export const isFav = (favs: Favs, owner: string | null, entry: string) => !!owner && !!favs[owner]?.includes(entry);

export function toggleFav(owner: string | null, entry: string, name: string) {
  if (!owner) return;
  const f = { ...get().favs };
  const list = f[owner] ?? [];
  const on = list.includes(entry);
  f[owner] = on ? list.filter((x) => x !== entry) : [...list, entry];
  if (!f[owner].length) delete f[owner];
  save(f);
  toast(on ? `${name} removed from favourites` : `${name} added to favourites`);
}

/** The menu item that adds or removes a favourite, for right-click menus. */
export function favItem(sourceId: string, entry: string, name: string): MenuItem[] {
  const owner = ownerOf(sourceId);
  if (!owner) return [];
  const on = isFav(get().favs, owner, entry);
  return [{ label: on ? 'Remove from favourites' : 'Add to favourites', icon: on ? 'starOff' : 'star', onClick: () => toggleFav(owner, entry, name) }];
}

/** The open source for a favourite's owner, connecting the saved connection first if needed. */
async function sourceFor(owner: string): Promise<string | null> {
  if (owner.startsWith('c:')) {
    const savedId = owner.slice(2);
    if (!get().savedToSource[savedId]) await connectSaved(savedId);
    return get().savedToSource[savedId] ?? null;
  }
  const path = owner.slice(2);
  return get().sourceOrder.find((id) => get().sources[id]?.info.file === path) ?? null;
}

/** Opens a favourite: a database's overview, or a table. */
export async function openFav(owner: string, entry: string) {
  const sid = await sourceFor(owner);
  if (!sid) return;
  const { db, table } = parseEntry(entry);
  if (!get().sources[sid]?.dbs?.[db]) return toast(`${db} is not on this server any more.`, true);
  if (!table) return openDatabase(sid, db);
  let list = get().sources[sid]?.dbs?.[db]?.tables;
  if (!list) {
    await loadTables(sid, db);
    list = get().sources[sid]?.dbs?.[db]?.tables;
  }
  const t: TableInfo | undefined = list?.find((x) => x.label === table);
  if (!t) return toast(`${table} is not in ${db} any more.`, true);
  openTable(sid, t.table, t.label);
}
