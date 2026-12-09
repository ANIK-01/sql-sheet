import type { AlterOp, ColumnSpec, StructureColumn, TableStructure } from '../../api';
import { get, set } from '../../state/store';

/** One row of the structure editor: a column as it is (`orig`) and as edited. */
export interface DraftColumn extends ColumnSpec {
  key: string;
  orig?: StructureColumn;
  dropped: boolean;
}

interface Snapshot {
  columns: DraftColumn[];
  comment: string;
}

/** Structure edits of one tab, kept until applied or discarded (also while the tab is hidden). */
export interface Draft extends Snapshot {
  base: TableStructure;
  /** Earlier states, for Undo (latest last). */
  history: Snapshot[];
}

export type Field = 'name' | 'typeName' | 'nullable' | 'defaultSql' | 'comment';
export const FIELDS: Field[] = ['name', 'typeName', 'nullable', 'defaultSql', 'comment'];

const fromBase = (c: StructureColumn): DraftColumn => ({
  key: `c:${c.name}`,
  orig: c,
  name: c.name,
  typeName: c.typeName,
  nullable: c.nullable,
  defaultSql: c.defaultSql,
  comment: c.comment,
  dropped: false,
});

const origValue = (c: DraftColumn, f: Field) => (c.orig ? (f === 'name' ? c.orig.name : c.orig[f]) : undefined);

/** A field that differs from the table as it is. */
export const fieldChanged = (c: DraftColumn, f: Field) => !!c.orig && !c.dropped && c[f] !== origValue(c, f);

const put = (tabId: string, d: Draft | null) =>
  set((s) => {
    const { [tabId]: _old, ...rest } = s.structureDrafts;
    return { structureDrafts: d ? { ...rest, [tabId]: d } : rest };
  });

const draftOf = (tabId: string) => get().structureDrafts[tabId];

/** Starts editing from the structure just read (replacing any edits). */
export function resetDraft(tabId: string, base: TableStructure) {
  put(tabId, { base, columns: base.columns.map(fromBase), comment: base.comment, history: [] });
}

/** Saves the current state for Undo; call before an edit starts (focus, toggle, add, remove). */
export function remember(tabId: string) {
  const d = draftOf(tabId);
  if (!d) return;
  const last = d.history[d.history.length - 1];
  if (last && JSON.stringify(last) === JSON.stringify({ columns: d.columns, comment: d.comment })) return;
  put(tabId, { ...d, history: [...d.history, { columns: d.columns, comment: d.comment }] });
}

export function editColumn(tabId: string, key: string, patch: Partial<DraftColumn>) {
  const d = draftOf(tabId);
  if (d) put(tabId, { ...d, columns: d.columns.map((c) => (c.key === key ? { ...c, ...patch } : c)) });
}

export function setTableComment(tabId: string, comment: string) {
  const d = draftOf(tabId);
  if (d) put(tabId, { ...d, comment });
}

export function addColumn(tabId: string) {
  remember(tabId);
  const d = draftOf(tabId)!;
  const n = d.columns.filter((c) => !c.orig).length + 1;
  put(tabId, { ...d, columns: [...d.columns, { key: `new:${Date.now()}`, name: `new_column${n > 1 ? n : ''}`, typeName: '', nullable: true, defaultSql: null, comment: '', dropped: false }] });
}

/** Removes a column (or brings a removed one back); a new column just goes away. */
export function toggleDrop(tabId: string, key: string) {
  remember(tabId);
  const d = draftOf(tabId)!;
  const c = d.columns.find((x) => x.key === key);
  if (!c) return;
  put(tabId, { ...d, columns: c.orig ? d.columns.map((x) => (x.key === key ? { ...fromBase(x.orig!), key: x.key, dropped: !x.dropped } : x)) : d.columns.filter((x) => x.key !== key) });
}

/** Puts one field back as the table has it. */
export function undoField(tabId: string, key: string, f: Field | 'tableComment') {
  remember(tabId);
  const d = draftOf(tabId)!;
  if (f === 'tableComment') return put(tabId, { ...d, comment: d.base.comment });
  put(tabId, { ...d, columns: d.columns.map((c) => (c.key === key && c.orig ? { ...c, [f]: origValue(c, f) } : c)) });
}

/** Steps back one edit. */
export function undoLast(tabId: string) {
  const d = draftOf(tabId);
  const last = d?.history[d.history.length - 1];
  if (!d || !last) return;
  // an edit still being typed counts as the latest change
  const same = JSON.stringify(last) === JSON.stringify({ columns: d.columns, comment: d.comment });
  const target = same ? d.history[d.history.length - 2] : last;
  const history = d.history.slice(0, same ? -2 : -1);
  if (target) put(tabId, { ...d, ...target, history });
  else put(tabId, { ...d, columns: d.base.columns.map(fromBase), comment: d.base.comment, history: [] });
}

export function discard(tabId: string) {
  const d = draftOf(tabId);
  if (d) resetDraft(tabId, d.base);
}

/** The edits as ALTER operations, and how many changes they are (fields, added, removed). */
export function changesOf(d: Draft | undefined): { ops: AlterOp[]; count: number } {
  if (!d) return { ops: [], count: 0 };
  const ops: AlterOp[] = [];
  let count = 0;
  const spec = (c: DraftColumn): ColumnSpec => ({ name: c.name, typeName: c.typeName, nullable: c.nullable, defaultSql: c.defaultSql, comment: c.comment });
  for (const c of d.columns) {
    if (!c.orig) {
      ops.push({ kind: 'add', to: spec(c) });
      count++;
    } else if (c.dropped) {
      ops.push({ kind: 'drop', column: c.orig.name });
      count++;
    } else {
      const n = FIELDS.filter((f) => fieldChanged(c, f)).length;
      if (n) {
        ops.push({ kind: 'change', column: c.orig.name, to: spec(c) });
        count += n;
      }
    }
  }
  if (d.comment !== d.base.comment) {
    ops.push({ kind: 'tableComment', comment: d.comment });
    count++;
  }
  return { ops, count };
}

export const isDirty = (tabId: string) => changesOf(get().structureDrafts[tabId]).count > 0;

export function dropDraft(tabId: string) {
  put(tabId, null);
}
