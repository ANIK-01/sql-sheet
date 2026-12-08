import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Change, type ColumnDef } from '../../api';
import { set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { useDebounced } from '../../shared/useDebounced';
import { openCreatedTable } from './actions';
import { findType, typesFor, type TypeOption } from './types';

interface Row extends ColumnDef {
  key: number;
}
type DefaultChoice = 'none' | 'null' | 'now' | 'value';

let nextKey = 1;
const blank = (list: TypeOption[], over: Partial<ColumnDef> = {}): Row => {
  // a text type to start with: VARCHAR where there is one, else TEXT
  const text = list.find((t) => t.len) ?? list.find((t) => /^text$/i.test(t.name)) ?? list[0];
  return { key: nextKey++, name: '', typeName: text.name, length: text.len ?? '', nullable: true, primary: false, auto: false, default: { kind: 'none' }, ...over };
};
const idColumn = (list: TypeOption[]): Row => {
  const int = list.find((t) => t.int) ?? list[0];
  return { ...blank(list), name: 'id', typeName: int.name, length: '', nullable: false, primary: true, auto: true };
};
const createdAt = (list: TypeOption[]): Row => {
  const ts = list.find((t) => t.now) ?? list[0];
  return { ...blank(list), name: 'created_at', typeName: ts.name, length: '', nullable: false, default: { kind: 'now' } };
};

/** Create table: one row per column, the CREATE TABLE shown live. */
export function CreateTableDialog() {
  const target = useApp((s) => s.newTable);
  const src = useApp((s) => (target ? s.sources[target.sourceId] : undefined));
  const list = useMemo(() => typesFor(src?.info.driver ?? 'sqlite'), [src?.info.driver]);
  const [name, setName] = useState('');
  const [rows, setRows] = useState<Row[]>(() => [idColumn(list), blank(list)]);
  const [sql, setSql] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const dragFrom = useRef<number | null>(null);
  const lastName = useRef<HTMLInputElement | null>(null);
  const close = () => set({ newTable: null });

  const db = target?.db === 'main' && src?.info.flat ? null : (target?.db ?? null);
  const change = useMemo<Change>(
    () => ({ kind: 'createTable', db, table: { name: name.trim(), columns: rows.map(({ key: _k, ...c }) => ({ ...c, name: c.name.trim() })) } }),
    [db, name, rows],
  );
  const debounced = useDebounced(change, 150);
  useEffect(() => {
    if (!target) return;
    api.change
      .preview(target.sourceId, debounced)
      .then((p) => { setSql(p.sql); setProblem(''); })
      .catch((e) => setProblem(e instanceof Error ? e.message : String(e)));
  }, [debounced, target]);

  if (!target || !src) return null;
  const put = (key: number, p: Partial<ColumnDef>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const add = () => {
    setRows((rs) => [...rs, blank(list)]);
    setTimeout(() => lastName.current?.focus(), 0);
  };
  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.change.apply(target.sourceId, change);
      close();
      toast(`Table ${name.trim()} created`);
      if (r.table) await openCreatedTable(target.sourceId, target.db, r.table);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const defaultChoice = (r: Row): DefaultChoice => r.default.kind;
  const setDefault = (r: Row, k: DefaultChoice) =>
    put(r.key, { default: k === 'value' ? { kind: 'value', value: r.default.kind === 'value' ? r.default.value : '' } : { kind: k } });

  return (
    <Dialog title="Create table" onClose={close} wide>
      <div className="ct-head">
        <label className="grow">
          <span>Table name</span>
          <input autoFocus value={name} placeholder="products" onChange={(e) => setName(e.target.value)} data-testid="ct-name" spellCheck={false} />
        </label>
        <label>
          <span>In</span>
          <input value={src.info.flat ? src.info.label : target.db} disabled />
        </label>
      </div>

      <div className="ct-grid ct-labels">
        <span />
        <span>Column</span>
        <span>Type</span>
        <span>Length</span>
        <span title="Primary key">PK</span>
        <span title="Can be empty (NULL)">Null</span>
        <span title="Filled in by the database (auto increment)">Auto</span>
        <span>Default</span>
        <span />
      </div>
      <div className="ct-rows" data-testid="ct-rows">
        {rows.map((r, i) => {
          const t = findType(list, r.typeName);
          const canAuto = !!t?.int || /int|serial/i.test(r.typeName);
          const choice = defaultChoice(r);
          return (
            <div
              key={r.key}
              className="ct-grid ct-row"
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                const from = dragFrom.current;
                if (from === null || from === i) return;
                setRows((rs) => {
                  const copy = [...rs];
                  const [moved] = copy.splice(from, 1);
                  copy.splice(i, 0, moved);
                  return copy;
                });
              }}
            >
              <span className="ct-grip" draggable onDragStart={() => (dragFrom.current = i)} title="Drag to reorder">
                <Icon name="grip" size={14} />
              </span>
              <input ref={i === rows.length - 1 ? lastName : undefined} value={r.name} placeholder="name" onChange={(e) => put(r.key, { name: e.target.value })} spellCheck={false} data-testid={`ct-col-${i}`} />
              <input
                list={`ct-types-${src.info.driver}`}
                value={r.typeName}
                onChange={(e) => {
                  const nt = findType(list, e.target.value);
                  put(r.key, { typeName: e.target.value, length: nt ? nt.len ?? '' : r.length, auto: r.auto && !!nt?.int, default: r.default.kind === 'now' && !nt?.now ? { kind: 'none' } : r.default });
                }}
                spellCheck={false}
                data-testid={`ct-type-${i}`}
              />
              <input value={r.length} placeholder={t && !t.len ? '—' : ''} disabled={!!t && !t.len && !r.length} onChange={(e) => put(r.key, { length: e.target.value })} />
              <input type="checkbox" checked={r.primary} onChange={(e) => put(r.key, { primary: e.target.checked, nullable: e.target.checked ? false : r.nullable, auto: e.target.checked && r.auto })} aria-label={`${r.name || 'column'} is the primary key`} />
              <input type="checkbox" checked={r.nullable} disabled={r.primary} onChange={(e) => put(r.key, { nullable: e.target.checked })} aria-label={`${r.name || 'column'} can be NULL`} />
              <input type="checkbox" checked={r.auto} disabled={!canAuto} title={canAuto ? 'Numbered by the database' : 'Only whole-number types'} onChange={(e) => put(r.key, { auto: e.target.checked, primary: e.target.checked || r.primary, nullable: e.target.checked ? false : r.nullable })} aria-label={`${r.name || 'column'} is auto`} />
              <span className="ct-default">
                <select value={choice} disabled={r.auto} onChange={(e) => setDefault(r, e.target.value as DefaultChoice)}>
                  <option value="none">None</option>
                  {r.nullable && <option value="null">NULL</option>}
                  {t?.now && <option value="now">Now</option>}
                  <option value="value">Value…</option>
                </select>
                {choice === 'value' && r.default.kind === 'value' && (
                  <input value={r.default.value} placeholder="0" onChange={(e) => put(r.key, { default: { kind: 'value', value: e.target.value } })} />
                )}
              </span>
              <button className="x" title="Remove column" aria-label="Remove column" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                <Icon name="x" size={14} />
              </button>
            </div>
          );
        })}
      </div>
      <datalist id={`ct-types-${src.info.driver}`}>
        {list.map((t) => <option key={t.name} value={t.name} />)}
      </datalist>
      <div className="ct-tools">
        <button className="link" onClick={add} data-testid="ct-add"><Icon name="plus" size={14} /> Add column</button>
        {!rows.some((r) => r.name === 'created_at') && (
          <button className="link muted-link" onClick={() => setRows((rs) => [...(rs.some((r) => r.name === 'id') ? [] : [idColumn(list)]), ...rs, createdAt(list)])}>
            Add {rows.some((r) => r.name === 'id') ? '' : 'id and '}created_at
          </button>
        )}
      </div>

      <div className="ar-sql-head">
        <span className="muted small">SQL preview</span>
        <span className="spacer" />
        {sql && <button className="link small" onClick={() => navigator.clipboard.writeText(sql).then(() => toast('SQL copied'))} data-testid="ct-copy">Copy SQL</button>}
      </div>
      <pre className={`ar-sql${problem ? ' stale' : ''}`} data-testid="ct-sql">{sql || ' '}</pre>
      {problem && <p className="ar-err" data-testid="ct-problem">{problem}</p>}
      <div className="dlg-actions">
        <span className="spacer" />
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={create} disabled={busy || !!problem} data-testid="ct-create">{busy ? 'Creating…' : 'Create table'}</button>
      </div>
    </Dialog>
  );
}
