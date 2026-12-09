import type { AlterOp, ColumnSpec, ForeignKeyInfo, IndexInfo, IndexType, StructureColumn, TableStructure } from '../../api';
import { get, set } from '../../state/store';

/** One row of the structure editor: a column as it is (`orig`) and as edited. */
export interface DraftColumn extends ColumnSpec {
  key: string;
  orig?: StructureColumn;
  dropped: boolean;
}

/** An index as it is (`orig`) and as edited; an edited one is dropped and made again. */
export interface DraftIndex {
  key: string;
  orig?: IndexInfo;
  name: string;
  type: IndexType;
  columns: string[];
  dropped: boolean;
}

/** A foreign key as it is and as edited; an edited one is dropped and added again. */
export interface DraftFk extends Omit<ForeignKeyInfo, never> {
  key: string;
  orig?: ForeignKeyInfo;
  dropped: boolean;
}

/** Table name and MySQL options as edited (the next auto ID as typed). */
export interface DraftOptions {
  name: string;
  engine: string;
  collation: string;
  autoIncrement: string;
}

interface Snapshot {
  columns: DraftColumn[];
  comment: string;
  indexes: DraftIndex[];
  fks: DraftFk[];
  options: DraftOptions;
}

const optionsFromBase = (b: TableStructure, name: string): DraftOptions => ({ name, engine: b.options.engine, collation: b.options.collation, autoIncrement: b.options.autoIncrement == null ? '' : String(b.options.autoIncrement) });

const fkFromBase = (f: ForeignKeyInfo): DraftFk => ({ ...f, key: `f:${f.name}`, orig: f, dropped: false });

/** An existing foreign key whose name, columns, target or actions changed. */
export const fkChanged = (f: DraftFk) => {
  if (!f.orig || f.dropped) return false;
  const pick = (x: ForeignKeyInfo) => JSON.stringify([x.name, x.columns, x.refTable, x.refSchema, x.refColumns, x.onDelete, x.onUpdate]);
  return pick(f) !== pick(f.orig);
};

export const indexType = (i: IndexInfo): IndexType => (i.primary ? 'primary' : i.fulltext ? 'fulltext' : i.unique ? 'unique' : 'index');

const indexFromBase = (i: IndexInfo): DraftIndex => ({ key: `i:${i.name}`, orig: i, name: i.name, type: indexType(i), columns: i.columns, dropped: false });

/** An existing index whose name, kind or columns were changed. */
export const indexChanged = (i: DraftIndex) =>
  !!i.orig && !i.dropped && (i.name !== i.orig.name || i.type !== indexType(i.orig) || i.columns.join('\u0000') !== i.orig.columns.join('\u0000'));

/** Structure edits of one tab, kept until applied or discarded (also while the tab is hidden). */
export interface Draft extends Snapshot {
  base: TableStructure;
  /** The options as they are now. */
  baseOptions: DraftOptions;
  /** Earlier states, for Undo (latest last). */
  history: Snapshot[];
}

export type Field = 'name' | 'typeName' | 'nullable' | 'defaultSql' | 'comment' | 'auto';
export const FIELDS: Field[] = ['name', 'typeName', 'nullable', 'defaultSql', 'comment', 'auto'];

/** The column fills itself now (auto increment, identity or serial). */
export const isAuto = (c: StructureColumn) => /auto|identity|^serial$/i.test(c.extra);

const fromBase = (c: StructureColumn): DraftColumn => ({
  key: `c:${c.name}`,
  orig: c,
  name: c.name,
  typeName: c.typeName,
  nullable: c.nullable,
  defaultSql: c.defaultSql,
  comment: c.comment,
  auto: isAuto(c),
  dropped: false,
});

const origValue = (c: DraftColumn, f: Field) => (c.orig ? (f === 'name' ? c.orig.name : f === 'auto' ? isAuto(c.orig) : c.orig[f]) : undefined);

/** Ticks or unticks "fills itself"; MySQL keeps one such column, so the others are unticked. */
export function setAuto(tabId: string, key: string, on: boolean, onlyOne: boolean) {
  remember(tabId);
  const d = draftOf(tabId)!;
  put(tabId, {
    ...d,
    columns: d.columns.map((c) =>
      c.key === key ? { ...c, auto: on, ...(on ? { defaultSql: null, nullable: false } : {}) } : on && onlyOne && c.auto ? { ...c, auto: false } : c,
    ),
  });
}

/** A field that differs from the table as it is. */
export const fieldChanged = (c: DraftColumn, f: Field) => !!c.orig && !c.dropped && c[f] !== origValue(c, f);

const put = (tabId: string, d: Draft | null) =>
  set((s) => {
    const { [tabId]: _old, ...rest } = s.structureDrafts;
    return { structureDrafts: d ? { ...rest, [tabId]: d } : rest };
  });

const draftOf = (tabId: string) => get().structureDrafts[tabId];

const snap = (d: Draft): Snapshot => ({ columns: d.columns, comment: d.comment, indexes: d.indexes, fks: d.fks, options: d.options });

/** Adds a foreign key, or changes one (same key). */
export function saveFk(tabId: string, fk: DraftFk) {
  remember(tabId);
  const d = draftOf(tabId)!;
  const exists = d.fks.some((f) => f.key === fk.key);
  put(tabId, { ...d, fks: exists ? d.fks.map((f) => (f.key === fk.key ? fk : f)) : [...d.fks, fk] });
}

export function toggleDropFk(tabId: string, key: string) {
  remember(tabId);
  const d = draftOf(tabId)!;
  const f = d.fks.find((x) => x.key === key);
  if (!f) return;
  put(tabId, { ...d, fks: f.orig ? d.fks.map((x) => (x.key === key ? { ...fkFromBase(x.orig!), dropped: !x.dropped } : x)) : d.fks.filter((x) => x.key !== key) });
}

export function undoFk(tabId: string, key: string) {
  remember(tabId);
  const d = draftOf(tabId)!;
  put(tabId, { ...d, fks: d.fks.map((x) => (x.key === key && x.orig ? fkFromBase(x.orig) : x)) });
}

/** Adds an index, or replaces one being edited (same key). */
export function saveIndex(tabId: string, index: DraftIndex) {
  remember(tabId);
  const d = draftOf(tabId)!;
  const exists = d.indexes.some((i) => i.key === index.key);
  put(tabId, { ...d, indexes: exists ? d.indexes.map((i) => (i.key === index.key ? index : i)) : [...d.indexes, index] });
}

/** Removes an index (or brings a removed one back); a new index just goes away. */
export function toggleDropIndex(tabId: string, key: string) {
  remember(tabId);
  const d = draftOf(tabId)!;
  const i = d.indexes.find((x) => x.key === key);
  if (!i) return;
  put(tabId, { ...d, indexes: i.orig ? d.indexes.map((x) => (x.key === key ? { ...indexFromBase(x.orig!), dropped: !x.dropped } : x)) : d.indexes.filter((x) => x.key !== key) });
}

/** Puts an edited index back as it is. */
export function undoIndex(tabId: string, key: string) {
  remember(tabId);
  const d = draftOf(tabId)!;
  put(tabId, { ...d, indexes: d.indexes.map((x) => (x.key === key && x.orig ? indexFromBase(x.orig) : x)) });
}

/** Starts editing from the structure just read (replacing any edits). */
export function resetDraft(tabId: string, base: TableStructure, tableName?: string) {
  const name = tableName ?? draftOf(tabId)?.baseOptions.name ?? '';
  const options = optionsFromBase(base, name);
  put(tabId, { base, baseOptions: options, options, columns: base.columns.map(fromBase), comment: base.comment, indexes: base.indexes.map(indexFromBase), fks: base.foreignKeys.map(fkFromBase), history: [] });
}

export function setOption(tabId: string, patch: Partial<DraftOptions>) {
  const d = draftOf(tabId);
  if (d) put(tabId, { ...d, options: { ...d.options, ...patch } });
}

export function undoOption(tabId: string, k: keyof DraftOptions) {
  remember(tabId);
  const d = draftOf(tabId)!;
  put(tabId, { ...d, options: { ...d.options, [k]: d.baseOptions[k] } });
}

/** Saves the current state for Undo; call before an edit starts (focus, toggle, add, remove). */
export function remember(tabId: string) {
  const d = draftOf(tabId);
  if (!d) return;
  const last = d.history[d.history.length - 1];
  if (last && JSON.stringify(last) === JSON.stringify(snap(d))) return;
  put(tabId, { ...d, history: [...d.history, snap(d)] });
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
  put(tabId, { ...d, columns: [...d.columns, { key: `new:${Date.now()}`, name: `new_column${n > 1 ? n : ''}`, typeName: '', nullable: true, defaultSql: null, comment: '', auto: false, dropped: false }] });
}

/** Moves a column to another place in the list (dropped columns keep their place). */
export function moveColumn(tabId: string, key: string, to: number) {
  remember(tabId);
  const d = draftOf(tabId)!;
  const from = d.columns.findIndex((c) => c.key === key);
  if (from < 0 || to < 0 || to >= d.columns.length || from === to) return;
  const columns = [...d.columns];
  const [c] = columns.splice(from, 1);
  columns.splice(to, 0, c);
  put(tabId, { ...d, columns });
}

/** MODIFY … AFTER steps that turn the order the database will have into the order shown. */
export function planMoves(d: Draft): { ops: AlterOp[]; moved: Set<string> } {
  const moved = new Set<string>();
  if (!d.base.caps.moveColumns) return { ops: [], moved };
  const live = d.columns.filter((c) => !c.dropped);
  const target = live.map((c) => c.key);
  // after the column edits: existing columns in their old order, new ones added at the end
  const order = d.base.columns.map((b) => live.find((c) => c.orig?.name === b.name)?.key).filter((k): k is string => !!k);
  order.push(...live.filter((c) => !c.orig).map((c) => c.key));
  const ops: AlterOp[] = [];
  for (let i = 0; i < target.length; i++) {
    if (order[i] === target[i]) continue;
    const c = live.find((x) => x.key === target[i])!;
    order.splice(order.indexOf(c.key), 1);
    order.splice(i, 0, c.key);
    moved.add(c.key);
    const after = i === 0 ? null : live.find((x) => x.key === target[i - 1])!.name;
    ops.push({ kind: 'moveColumn', column: c.orig?.name ?? null, to: { name: c.name, typeName: c.typeName, nullable: c.nullable, defaultSql: c.defaultSql, comment: c.comment, auto: c.auto }, after });
  }
  return { ops, moved };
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
  const same = JSON.stringify(last) === JSON.stringify(snap(d));
  const target = same ? d.history[d.history.length - 2] : last;
  const history = d.history.slice(0, same ? -2 : -1);
  if (target) put(tabId, { ...d, ...target, history });
  else resetDraft(tabId, d.base, d.baseOptions.name);
}

export function discard(tabId: string) {
  const d = draftOf(tabId);
  if (d) resetDraft(tabId, d.base, d.baseOptions.name);
}

/** The edits as ALTER operations, and how many changes they are (fields, added, removed). */
export function changesOf(d: Draft | undefined): { ops: AlterOp[]; count: number } {
  if (!d) return { ops: [], count: 0 };
  const ops: AlterOp[] = [];
  let count = 0;
  // keys and indexes that go or change are dropped first, and made again after the columns
  const later: AlterOp[] = [];
  const fkLater: AlterOp[] = [];
  for (const f of d.fks) {
    const add: AlterOp = { kind: 'addForeignKey', name: f.name, columns: f.columns, refTable: f.refTable, refSchema: f.refSchema, refColumns: f.refColumns, onDelete: f.onDelete, onUpdate: f.onUpdate };
    if (!f.orig) fkLater.push(add);
    else if (f.dropped) ops.push({ kind: 'dropForeignKey', name: f.orig.name });
    else if (fkChanged(f)) {
      ops.push({ kind: 'dropForeignKey', name: f.orig.name });
      fkLater.push(add);
    } else continue;
    count++;
  }
  for (const i of d.indexes) {
    const add: AlterOp = { kind: 'addIndex', name: i.name, indexType: i.type, columns: i.columns };
    if (!i.orig) later.push(add);
    else if (i.dropped) ops.push({ kind: 'dropIndex', name: i.orig.name });
    else if (indexChanged(i)) {
      ops.push({ kind: 'dropIndex', name: i.orig.name });
      later.push(add);
    } else continue;
    count++;
  }
  const spec = (c: DraftColumn): ColumnSpec => ({ name: c.name, typeName: c.typeName, nullable: c.nullable, defaultSql: c.defaultSql, comment: c.comment, auto: c.auto });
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
  const moves = planMoves(d);
  ops.push(...moves.ops);
  count += moves.ops.length;
  ops.push(...later, ...fkLater);
  if (d.comment !== d.base.comment) {
    ops.push({ kind: 'tableComment', comment: d.comment });
    count++;
  }
  const o = d.options;
  const b = d.baseOptions;
  if (o.engine !== b.engine) ops.push({ kind: 'setEngine', engine: o.engine });
  if (o.collation !== b.collation) ops.push({ kind: 'setCollation', collation: o.collation });
  if (o.autoIncrement !== b.autoIncrement && /^\d+$/.test(o.autoIncrement)) ops.push({ kind: 'setAutoIncrement', value: Number(o.autoIncrement) });
  count += (['engine', 'collation', 'autoIncrement'] as const).filter((k) => o[k] !== b[k]).length;
  // the statements before a rename use the old name, so it goes last
  if (o.name !== b.name) {
    ops.push({ kind: 'renameTable', to: o.name });
    count++;
  }
  return { ops, count };
}

export const isDirty = (tabId: string) => changesOf(get().structureDrafts[tabId]).count > 0;

export function dropDraft(tabId: string) {
  put(tabId, null);
}
