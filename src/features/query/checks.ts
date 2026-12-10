import { forceLinting, linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { api, type TableRef } from '../../api';
import { get } from '../../state/store';
import { checkSql, errorSpot, tablesUsed, type Names, type Problem } from './lint';

/** The database's error from the last Run, where it points in the editor; cleared by typing. */
export interface RunError {
  from: number;
  to: number;
  message: string;
  doc: string;
}

const columnCache = new Map<string, Promise<string[] | undefined>>();

/** Table and column names of the database a query tab runs on, for the name warnings. */
async function namesFor(tabId: string, sql: string, driver: string): Promise<Names | undefined> {
  const tab = get().tabs.find((t) => t.id === tabId);
  if (!tab) return undefined;
  const db = tab.db ?? 'main';
  const infos = get().sources[tab.sourceId]?.dbs?.[db]?.tables;
  if (!infos) return undefined;
  const byName = new Map(infos.map((i) => [i.table.name.toLowerCase(), i.table] as [string, TableRef]));
  const loaded = new Map<string, string[] | undefined>();
  await Promise.all(
    tablesUsed(sql, driver)
      .filter((n) => byName.has(n))
      .map(async (n) => {
        const key = `${tab.sourceId}|${db}|${n}`;
        if (!columnCache.has(key)) columnCache.set(key, api.edit.columns(tab.sourceId, byName.get(n)!).then((cols) => cols.map((c) => c.name.toLowerCase())).catch(() => undefined));
        loaded.set(n, await columnCache.get(key));
      }),
  );
  return { tables: new Set(byName.keys()), columns: (t) => loaded.get(t) };
}

/** Columns may have changed (a refresh, a structure edit): read them again next time. */
export const forgetColumns = () => columnCache.clear();

const toDiagnostic = (p: Problem): Diagnostic => ({
  from: p.from,
  to: Math.max(p.to, p.from + 1),
  severity: p.severity,
  message: p.message,
  actions: p.fix ? [{ name: p.fix.label, apply: (v, from, to) => v.dispatch({ changes: { from, to, insert: p.fix!.insert } }) }] : undefined,
});

/**
 * Marks for the editor: problems found while typing, plus the database's error from the last
 * Run while the text is unchanged. `report` gets them too, for the bar under the editor.
 */
export function sqlChecks(tabId: string, driver: () => string, runError: () => RunError | null, report: (d: Diagnostic[]) => void) {
  return [
    lintGutter(),
    linter(
      async (view) => {
        const doc = view.state.doc.toString();
        const d = driver();
        const found = checkSql(doc, d, await namesFor(tabId, doc, d)).map(toDiagnostic);
        const err = runError();
        if (err && err.doc === doc) found.unshift({ from: err.from, to: Math.max(err.to, err.from + 1), severity: 'error', message: `The database says: ${err.message}`, source: 'run' });
        found.forEach((x) => { x.to = Math.min(x.to, doc.length); x.from = Math.min(x.from, x.to); });
        report(found);
        return found;
      },
      { delay: 450, needsRefresh: (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(recheck))) },
    ),
  ];
}

/** After a failed Run: where the error points, in the editor's text. */
export function placeRunError(view: EditorView, message: string, ran: string): RunError | null {
  const doc = view.state.doc.toString();
  const base = doc.indexOf(ran);
  const spot = errorSpot(message, ran);
  if (base < 0 || !spot) return null;
  return { from: base + spot.from, to: base + spot.to, message, doc };
}

const recheck = StateEffect.define<null>();

/** Checks again now (after a Run, whose error is part of the marks). */
export function checkNow(view: EditorView) {
  view.dispatch({ effects: recheck.of(null) });
  forceLinting(view);
}
