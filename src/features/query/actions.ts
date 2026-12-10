import { api } from '../../api';
import { get, patchTab, set, toast } from '../../state/store';
import { loadPage } from '../tabs/actions';
import { forgetColumns } from './checks';
import { loadTables } from '../explorer/actions';

/** Runs the selected text, or the whole editor, on the tab's source and database. */
/** Runs SQL in a query tab. Returns the database's error message, or null when it ran. */
export async function runQuery(tabId: string, sql: string): Promise<string | null> {
  const t = get().tabs.find((x) => x.id === tabId);
  if (!t) return null;
  const text = sql.trim();
  if (!text) {
    toast('Write a query first.', true);
    return null;
  }
  set((s) => ({ pages: { ...s.pages, [tabId]: { page: s.pages[tabId]?.page ?? null, loading: true } } }));
  try {
    const r = await api.query.run(t.sourceId, t.db, text);
    patchTab(tabId, {
      resultId: r.resultId,
      ranSql: text,
      message: r.resultId ? '' : r.message,
      note: r.note,
      ms: r.ms,
      view: { ...t.view, offset: 0, sort: null, desc: false, filter: '', columnFilters: [] },
    });
    if (r.truncated) toast(r.note);
    if (!r.resultId) {
      toast(r.message || 'Done.');
      const db = t.db ?? 'main';
      forgetColumns();
      if (get().sources[t.sourceId]?.dbs?.[db]?.tables) loadTables(t.sourceId, db); // tables may have changed
    }
    await loadPage(tabId);
    return null;
  } catch (e) {
    patchTab(tabId, { resultId: null, message: (e as Error).message, note: '' });
    set((s) => ({ pages: { ...s.pages, [tabId]: { page: null, loading: false, error: (e as Error).message } } }));
    return (e as Error).message;
  }
}
