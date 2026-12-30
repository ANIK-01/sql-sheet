import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type IndexType } from '../../api';
import { patchTab, set, useApp, type MenuItem, type Tab } from '../../state/store';
import { openMenu } from '../../shared/Menu';
import { Icon } from '../../shared/Icon';
import { loadPage } from '../tabs/actions';
import { loadTables } from '../explorer/actions';
import { addColumn, changesOf, discard, editColumn, fieldChanged, indexChanged, fkChanged, moveColumn, planMoves, remember, setAuto, toggleDropFk, undoFk, resetDraft, toggleDrop, toggleDropIndex, undoField, undoIndex, undoLast, type DraftColumn, type DraftIndex, type Field } from './draft';
import { IndexDialog } from './IndexDialog';
import { isAuto, type DraftFk } from './draft';
import { ForeignKeyDialog } from './ForeignKeyDialog';
import { ColumnDialog } from './ColumnDialog';
import { TableDialog } from './TableDialog';
import { clampSide, saveSideWidth, savedSideWidth, SIDE_DEFAULT } from './sideWidth';

const isAutoCol = (c: DraftColumn) => !!c.orig && isAuto(c.orig);
import { ModeSwitch } from './ModeSwitch';
import { SqlPreviewDialog } from './SqlPreviewDialog';
import { ColumnSearch, nameMatches } from '../grid/ColumnSearch';
import { allowsUnsigned, isUnsigned, setUnsigned, withoutUnsigned } from './unsigned';
import { setView } from '../tabs/actions';
import { forgetColumns } from '../query/complete';

const TYPES: Record<string, string[]> = {
  mysql: ['int(11)', 'int(10) unsigned', 'bigint(20)', 'bigint(20) unsigned', 'tinyint(1)', 'decimal(10,2)', 'double', 'varchar(255)', 'text', 'longtext', 'date', 'datetime', 'timestamp', 'time', 'json', 'blob'],
  postgres: ['integer', 'bigint', 'smallint', 'numeric(10,2)', 'double precision', 'boolean', 'text', 'character varying(255)', 'date', 'timestamp without time zone', 'timestamp with time zone', 'jsonb', 'uuid', 'bytea'],
  sqlite: ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB'],
};

/** The structure tab: columns (editable), keys, indexes, comments; Preview SQL and Apply. */
/** Column names joined with commas, with the part matching the column search marked. */
function joined(names: string[], q: string) {
  return names.map((n, k) => {
    const at = q ? n.toLowerCase().indexOf(q.toLowerCase()) : -1;
    return (
      <span key={k}>
        {k > 0 && ', '}
        {at < 0 ? n : <>{n.slice(0, at)}<mark>{n.slice(at, at + q.length)}</mark>{n.slice(at + q.length)}</>}
      </span>
    );
  });
}

export function StructureView({ tab }: { tab: Tab }) {
  const draft = useApp((s) => s.structureDrafts[tab.id]);
  const driver = useApp((s) => s.sources[tab.sourceId]?.info.driver ?? '');
  const [error, setError] = useState('');
  const [sideW, setSideW] = useState(savedSideWidth);
  const [dragging, setDragging] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    let last = sideW;
    const move = (ev: PointerEvent) => {
      const r = bodyRef.current?.getBoundingClientRect();
      if (!r) return;
      last = clampSide(r.right - ev.clientX, r.width);
      setSideW(last);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      setDragging(false);
      saveSideWidth(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const resetSide = () => {
    setSideW(SIDE_DEFAULT);
    saveSideWidth(SIDE_DEFAULT);
  };
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState(false);
  const [indexEdit, setIndexEdit] = useState<DraftIndex | 'new' | null>(null);
  const [fkEdit, setFkEdit] = useState<DraftFk | 'new' | null>(null);
  const [colEdit, setColEdit] = useState<DraftColumn | null>(null);
  const [tableEdit, setTableEdit] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  // Moving a column by its grip uses mouse events, not the browser's drag and drop:
  // on Windows the window's file drop catches drag and drop, so it never reaches the page.
  const startMove = (e: React.PointerEvent<HTMLElement>, key: string, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    const scroller = grip.closest('.st-main') as HTMLElement | null;
    setDragKey(key);
    let at: number | null = null;
    const rowAt = (y: number, x: number) => {
      const tr = document.elementFromPoint(x, y)?.closest('tr[data-row]') as HTMLElement | null;
      return tr ? Number(tr.dataset.row) : null;
    };
    const move = (ev: PointerEvent) => {
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        if (ev.clientY < r.top + 28) scroller.scrollTop -= 12;
        else if (ev.clientY > r.bottom - 20) scroller.scrollTop += 12;
      }
      const x = (grip.getBoundingClientRect().right + 40);
      const i = rowAt(ev.clientY, x);
      if (i !== null && i !== at) { at = i; setDropAt(i); }
    };
    const done = (ok: boolean) => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', esc, true);
      if (ok && at !== null && at !== from) moveColumn(tab.id, key, at);
      setDragKey(null);
      setDropAt(null);
    };
    const up = () => done(true);
    const cancel = () => done(false);
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); done(false); } };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', esc, true);
  };
  const isView = useApp((s) => Object.values(s.sources[tab.sourceId]?.dbs ?? {}).flatMap((d) => d.tables ?? []).some((x) => x.kind === 'view' && x.table.name === tab.table?.name && (x.table.schema ?? null) === (tab.table?.schema ?? null)));

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      await api.browse.refresh(tab.sourceId).catch(() => undefined);
      resetDraft(tab.id, await api.structure.get(tab.sourceId, tab.table!), tab.table!.name);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, [tab.id, tab.sourceId, tab.table]);
  // keep edits made earlier (the tab may have been hidden); read the structure only the first time
  useEffect(() => { if (!draft) load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const editable = !isView;
  const { ops, count } = changesOf(draft);
  const data = draft?.base;
  const caps = data?.caps ?? { primaryKey: false, fulltext: false, foreignKeys: false, tableOptions: false, moveColumns: false, auto: false };
  const canMove = editable && caps.moveColumns;
  const movedKeys = draft ? planMoves(draft).moved : new Set<string>();
  const rowMenu = (e: React.MouseEvent, c: DraftColumn, i: number) => {
    if (!editable) return;
    e.preventDefault();
    const last = (draft?.columns.length ?? 1) - 1;
    const items: MenuItem[] = [];
    if (canMove && !c.dropped) {
      if (i > 0) items.push({ label: 'Move to top', icon: 'toTop', onClick: () => moveColumn(tab.id, c.key, 0) }, { label: 'Move up', icon: 'chevUp', onClick: () => moveColumn(tab.id, c.key, i - 1) });
      if (i < last) items.push({ label: 'Move down', icon: 'chevDown', onClick: () => moveColumn(tab.id, c.key, i + 1) }, { label: 'Move to bottom', icon: 'toBottom', onClick: () => moveColumn(tab.id, c.key, last) });
    }
    items.push({ label: c.dropped ? 'Undo remove' : 'Remove column', icon: c.dropped ? 'undo' : 'trash', divider: items.length > 0, onClick: () => toggleDrop(tab.id, c.key) });
    openMenu(e, items);
  };
  const hasPrimary = !!draft?.indexes.some((i) => i.type === 'primary' && !i.dropped);
  const indexTypes: IndexType[] = ['index', 'unique', ...(caps.fulltext ? ['fulltext' as const] : []), ...(caps.primaryKey && (!hasPrimary || (indexEdit !== 'new' && indexEdit?.type === 'primary')) ? ['primary' as const] : [])];

  const apply = () =>
    set({
      confirm: {
        sourceId: tab.sourceId,
        change: { kind: 'alterTable', table: tab.table!, ops },
        title: `Apply ${count} change${count === 1 ? '' : 's'} to ${tab.title}?`,
        warning: 'Changing a type or removing a column can lose data. The statements run one by one and can\'t be undone.',
        typeToConfirm: null,
        button: 'Apply',
        done: 'Structure changed',
        after: async () => {
          const renamed = draft && draft.options.name !== draft.baseOptions.name ? draft.options.name : null;
          if (renamed) {
            // the tab follows the table to its new name
            const table = { ...tab.table!, name: renamed };
            patchTab(tab.id, { table, title: tab.title.replace(/[^.]*$/, renamed) });
            forgetColumns(tab.sourceId);
            loadTables(tab.sourceId, tab.table!.db ?? 'main');
            resetDraft(tab.id, await api.structure.get(tab.sourceId, table), renamed);
          } else load();
          loadPage(tab.id);
        },
      },
    });

  const keyOf = (name: string) => {
    if (!data) return [];
    const tags: { text: string; kind: string; title: string }[] = [];
    if (data.indexes.some((i) => i.primary && i.columns.includes(name))) tags.push({ text: 'PK', kind: 'pk', title: 'Primary key' });
    for (const f of data.foreignKeys) {
      const i = f.columns.indexOf(name);
      if (i >= 0) tags.push({ text: 'FK', kind: 'fk', title: `Points at ${f.refTable}.${f.refColumns[i]}` });
    }
    if (data.indexes.some((i) => !i.primary && i.unique && i.columns.length === 1 && i.columns[0].replace(/ DESC$/, '') === name)) tags.push({ text: 'UQ', kind: 'ix', title: 'Unique' });
    else if (data.indexes.some((i) => !i.primary && i.columns[0].replace(/ DESC$/, '') === name)) tags.push({ text: 'IX', kind: 'ix', title: 'Has an index' });
    return tags;
  };

  /** An input that shows it changed and offers to put the old value back. */
  const cellInput = (c: DraftColumn, f: Exclude<Field, 'nullable' | 'auto'>, extra?: { mono?: boolean; list?: string; placeholder?: string }) => {
    const changed = fieldChanged(c, f);
    const value = f === 'defaultSql' ? c.defaultSql ?? '' : c[f];
    return (
      <div className={`st-cell${changed ? ' changed' : ''}`}>
        <input
          className={`st-in${extra?.mono ? ' mono' : ''}`}
          value={value}
          list={extra?.list}
          placeholder={extra?.placeholder}
          spellCheck={false}
          disabled={!editable || c.dropped || (f === 'defaultSql' && c.auto)}
          onFocus={() => remember(tab.id)}
          onChange={(e) => editColumn(tab.id, c.key, { [f]: f === 'defaultSql' ? (e.target.value === '' ? null : e.target.value) : e.target.value })}
          data-testid={`st-${f}-${c.orig?.name ?? c.key}`}
        />
        {changed && <button className="st-undo" title={`Undo: was ${String((f === 'name' ? c.orig!.name : c.orig![f]) ?? 'none') || 'empty'}`} onClick={() => undoField(tab.id, c.key, f)}><Icon name="undo" /></button>}
      </div>
    );
  };

  // MySQL: the type box holds the type alone; unsigned is a tag beside it that turns on and off
  const typeCell = (c: DraftColumn) => {
    if (driver !== 'mysql') return cellInput(c, 'typeName', { mono: true, list: `types-${driver}`, placeholder: 'type' });
    const changed = fieldChanged(c, 'typeName');
    const on = isUnsigned(c.typeName);
    const can = allowsUnsigned(c.typeName);
    const off = !editable || c.dropped;
    return (
      <div className={`st-cell${changed ? ' changed' : ''}`}>
        <input
          className="st-in mono"
          value={withoutUnsigned(c.typeName)}
          list={`types-${driver}`}
          placeholder="type"
          spellCheck={false}
          disabled={off}
          onFocus={() => remember(tab.id)}
          onChange={(e) => editColumn(tab.id, c.key, { typeName: setUnsigned(e.target.value, on || isUnsigned(e.target.value)) })}
          data-testid={`st-typeName-${c.orig?.name ?? c.key}`}
        />
        {can && (on || !off) && (
          <button
            className={`st-unsigned${on ? ' on' : ''}`}
            disabled={off}
            title={on ? 'Unsigned: no negative numbers. Click to allow them.' : 'Make unsigned: no negative numbers, twice the top value'}
            onClick={() => { remember(tab.id); editColumn(tab.id, c.key, { typeName: setUnsigned(c.typeName, !on) }); }}
            data-testid={`st-unsigned-${c.orig?.name ?? c.key}`}
          >
            {on ? 'unsigned' : 'U'}
          </button>
        )}
        {changed && <button className="st-undo" title={`Undo: was ${c.orig!.typeName}`} onClick={() => undoField(tab.id, c.key, 'typeName')}><Icon name="undo" /></button>}
      </div>
    );
  };

  const opt = (k: 'name' | 'engine' | 'collation' | 'autoIncrement', label: string) =>
    draft && (
      <span className={draft.options[k] !== draft.baseOptions[k] ? 'chg' : ''}>
        {label} <b>{draft.options[k] || '–'}</b>
      </span>
    );

  // Find columns: new columns always show, and a renamed one shows under its old name too
  const search = (tab.view.columnSearch ?? '').trim();
  const showCol = (c: DraftColumn) => !c.orig || nameMatches(search, c.name, c.orig.name);
  const shownCols = draft ? draft.columns.filter(showCol).length : 0;
  const usesMatch = (cols: string[]) => !search || cols.some((c) => nameMatches(search, c.replace(/ DESC$/, '')));
  const newColumn = () => {
    if (search) setView(tab.id, { columnSearch: '' });
    addColumn(tab.id);
  };

  return (
    <>
      <div className="gridbar">
        <ModeSwitch tab={tab} />
        {draft && data && <ColumnSearch tab={tab} shown={shownCols} total={draft.columns.length} />}
        <span className="muted small">{data && !search ? `${data.columns.length} column${data.columns.length === 1 ? '' : 's'}` : ''}</span>
        <span className="spacer" />
        <button className="icon" onClick={load} disabled={loading} title={count ? 'Refresh: read the structure again (your changes are discarded)' : 'Refresh: read the structure again'} data-testid="refresh-structure"><Icon name="refresh" /></button>
        {editable && <button onClick={newColumn} disabled={!data} data-testid="add-column"><Icon name="plus" />Column</button>}
        <button onClick={() => setPreview(true)} disabled={!data} data-testid="preview-sql"><Icon name="code" />Preview SQL</button>
      </div>
      {count > 0 && (
        <div className="st-pending" data-testid="structure-pending">
          <b>{count} change{count === 1 ? '' : 's'}</b>
          <span className="spacer" />
          <button onClick={() => undoLast(tab.id)} title="Undo the last change" data-testid="structure-undo"><Icon name="undo" />Undo</button>
          <button onClick={() => discard(tab.id)} data-testid="structure-discard">Discard all</button>
          <button className="primary" onClick={apply} data-testid="structure-apply"><Icon name="check" />Apply</button>
        </div>
      )}
      {draft && data && (
        <div className="st-summary" data-testid="structure-options">
          {opt('name', 'Name')}
          {caps.tableOptions && opt('engine', 'Engine')}
          {caps.tableOptions && opt('collation', 'Collation')}
          {caps.tableOptions && opt('autoIncrement', 'Next ID')}
          {data.hasComments && <span className={`st-sum-c${draft.comment !== data.comment ? ' chg' : ''}`} title={draft.comment}>Comment <b>{draft.comment || '–'}</b></span>}
          <span className="spacer" />
          {editable && <button className="small-btn" onClick={() => setTableEdit(true)} data-testid="edit-table"><Icon name="pencil" />Table</button>}
        </div>
      )}
      <div className={`st-body${dragging ? ' dragging' : ''}${dragKey ? ' moving' : ''}`} ref={bodyRef}>
        <div className="st-main">
          {error && <div className="grid-error">{error}</div>}
          {draft && data && (
            <table className="st-grid st-compact" data-testid="structure-columns">
              <thead>
                <tr>
                  {canMove && <th className="st-grip" />}
                  <th className="st-c-name">Column</th><th className="st-c-type">Type</th><th className="st-narrow">Null</th>
                  {caps.auto && <th className="st-narrow" title={driver === 'postgres' ? 'Identity: fills itself with the next number' : 'Auto increment: fills itself with the next number'}>Auto</th>}
                  <th className="st-c-def" title="As SQL: 'text', 0, CURRENT_TIMESTAMP. Empty for no default.">Default</th>
                  <th className="st-keys">Key</th>{data.hasComments && <th>Comment</th>}{editable && <th className="st-act2" />}
                </tr>
              </thead>
              <tbody>
                {draft.columns.map((c, i) => showCol(c) && (
                  <tr
                    key={c.key}
                    data-row={i}
                    className={`${c.dropped ? 'dropped' : !c.orig ? 'added' : ''}${dragKey === c.key ? ' lifting' : ''}${dropAt !== null && dropAt === i && dragKey && dragKey !== c.key ? (dropAt > draft.columns.findIndex((x) => x.key === dragKey) ? ' drop-below' : ' drop-here') : ''}`}
                    onContextMenu={(e) => rowMenu(e, c, i)}
                  >
                    {canMove && (
                      <td className="st-grip" onPointerDown={c.dropped ? undefined : (e) => startMove(e, c.key, i)} title="Drag to move, or right-click for Move up / down" data-testid={`st-grip-${c.orig?.name ?? c.key}`}>
                        <Icon name="grip" />
                      </td>
                    )}
                    <td className={search && nameMatches(search, c.name) ? 'st-name-hit' : undefined}>{cellInput(c, 'name')}{movedKeys.has(c.key) && <span className="st-moved">moved</span>}</td>
                    <td>{typeCell(c)}</td>
                    <td className="st-narrow">
                      <div className={`st-cell${fieldChanged(c, 'nullable') ? ' changed' : ''}`}>
                        <input type="checkbox" checked={c.nullable} disabled={!editable || c.dropped || c.auto} title="Can be NULL" onChange={(e) => { remember(tab.id); editColumn(tab.id, c.key, { nullable: e.target.checked }); }} data-testid={`st-nullable-${c.orig?.name ?? c.key}`} />
                        {fieldChanged(c, 'nullable') && <button className="st-undo" title={`Undo: was ${c.orig!.nullable ? 'NULL allowed' : 'NOT NULL'}`} onClick={() => undoField(tab.id, c.key, 'nullable')}><Icon name="undo" /></button>}
                      </div>
                    </td>
                    {caps.auto && (
                      <td className="st-narrow">
                        <div className={`st-cell${fieldChanged(c, 'auto') ? ' changed' : ''}`}>
                          <input
                            type="checkbox"
                            checked={c.auto}
                            disabled={!editable || c.dropped || (!c.auto && !/int|serial/i.test(c.typeName))}
                            title={/int|serial/i.test(c.typeName) ? (driver === 'postgres' ? 'Identity' : 'Auto increment') : 'Needs a whole-number type'}
                            onChange={(e) => setAuto(tab.id, c.key, e.target.checked, driver === 'mysql')}
                            data-testid={`st-auto-${c.orig?.name ?? c.key}`}
                          />
                          {fieldChanged(c, 'auto') && <button className="st-undo" title={`Undo: ${c.orig && isAutoCol(c) ? 'filled itself' : 'did not fill itself'}`} onClick={() => undoField(tab.id, c.key, 'auto')}><Icon name="undo" /></button>}
                        </div>
                      </td>
                    )}
                    <td>{cellInput(c, 'defaultSql', { mono: true, placeholder: c.auto ? '' : c.orig && !/auto|identity|serial/i.test(c.orig.extra) ? c.orig.extra || 'none' : 'none' })}</td>
                    <td className="st-keys">{c.orig ? keyOf(c.orig.name).map((k) => <span key={k.text} className={`st-key ${k.kind}`} title={k.title}>{k.text}</span>) : <span className="st-key new">new</span>}</td>
                    {data.hasComments && <td>{cellInput(c, 'comment', { placeholder: '' })}</td>}
                    {editable && (
                      <td className="st-act2">
                        {!c.dropped && <button className="st-undo" title="Edit this column" onClick={() => setColEdit(c)} data-testid={`st-edit-${c.orig?.name ?? c.key}`}><Icon name="pencil" /></button>}
                        <button className="st-undo" title={c.dropped ? 'Undo remove' : c.orig ? `Remove ${c.orig.name}` : 'Remove this new column'} onClick={() => toggleDrop(tab.id, c.key)} data-testid={`st-drop-${c.orig?.name ?? c.key}`}>
                          <Icon name={c.dropped ? 'undo' : 'trash'} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {shownCols === 0 && (
                  <tr><td colSpan={20} className="st-none" data-testid="no-columns">No columns match “{search}”. Press Esc in the column box to show them all.</td></tr>
                )}
              </tbody>
            </table>
          )}
          <datalist id={`types-${driver}`}>{(TYPES[driver] ?? []).map((t) => <option key={t} value={t} />)}</datalist>
          {!data && !error && <div className="grid-empty">Reading structure…</div>}
        </div>
        {draft && data && (
          <div className="st-vsplit" onPointerDown={startDrag} onDoubleClick={resetSide} title="Drag to resize. Double-click to reset." data-testid="structure-split" />
        )}
        {draft && data && (
          <aside className="st-side" style={{ width: sideW }} data-testid="structure-side">
            <div className="st-side-in">
            <div className="st-side-h">
              <Icon name="key" />Indexes <span className="muted">{draft.indexes.filter((i) => !i.dropped).length}</span>
              <span className="spacer" />
              {editable && <button className="st-undo" title="Add index" onClick={() => setIndexEdit('new')} data-testid="add-index"><Icon name="plus" /></button>}
            </div>
            <div data-testid="structure-indexes">
              {draft.indexes.length === 0 && <div className="st-none">No indexes</div>}
              {draft.indexes.map((i) => (
                <div key={i.key} className={`st-card${usesMatch(i.columns) ? '' : ' faded'}${i.dropped ? ' dropped' : !i.orig ? ' added' : indexChanged(i) ? ' changed' : ''}`}>
                  <div className="st-card-h">
                    <b title={i.name}>{i.name}</b>
                    <span className={`st-key ${i.type === 'primary' ? 'pk' : 'ix'}`}>{i.type === 'primary' ? 'PK' : i.type === 'unique' ? 'UQ' : i.type === 'fulltext' ? 'FT' : 'IX'}</span>
                    <span className="spacer" />
                    {editable && !i.dropped && (i.type !== 'primary' || caps.primaryKey) && <button className="st-undo" title="Change" onClick={() => setIndexEdit(i)} data-testid={`ix-edit-${i.name}`}><Icon name="pencil" /></button>}
                    {editable && indexChanged(i) && <button className="st-undo" title="Undo: put the index back as it is" onClick={() => undoIndex(tab.id, i.key)}><Icon name="undo" /></button>}
                    {editable && (i.type !== 'primary' || caps.primaryKey || i.dropped) && (
                      <button className="st-undo" title={i.dropped ? 'Undo remove' : `Remove ${i.name}`} onClick={() => toggleDropIndex(tab.id, i.key)} data-testid={`ix-drop-${i.name}`}><Icon name={i.dropped ? 'undo' : 'trash'} /></button>
                    )}
                  </div>
                  <div className="st-card-b">{joined(i.columns.map((c) => c.replace(/ DESC$/, ' ↓')), search)}</div>
                </div>
              ))}
            </div>
            {(draft.fks.length > 0 || (editable && caps.foreignKeys)) && (
              <>
                <div className="st-side-h">
                  <Icon name="link" />Foreign keys <span className="muted">{draft.fks.filter((f) => !f.dropped).length}</span>
                  <span className="spacer" />
                  {editable && caps.foreignKeys && <button className="st-undo" title="Add foreign key" onClick={() => setFkEdit('new')} data-testid="add-fk"><Icon name="plus" /></button>}
                </div>
                <div data-testid="structure-fks">
                  {draft.fks.length === 0 && <div className="st-none">No foreign keys</div>}
                  {draft.fks.map((f) => (
                    <div key={f.key} className={`st-card${usesMatch(f.columns) ? '' : ' faded'}${f.dropped ? ' dropped' : !f.orig ? ' added' : fkChanged(f) ? ' changed' : ''}`}>
                      <div className="st-card-h">
                        <b title={f.name}>{f.name}</b>
                        <span className="spacer" />
                        {editable && caps.foreignKeys && !f.dropped && <button className="st-undo" title="Change" onClick={() => setFkEdit(f)} data-testid={`fk-edit-${f.name}`}><Icon name="pencil" /></button>}
                        {editable && fkChanged(f) && <button className="st-undo" title="Undo: put the key back as it is" onClick={() => undoFk(tab.id, f.key)}><Icon name="undo" /></button>}
                        {editable && caps.foreignKeys && <button className="st-undo" title={f.dropped ? 'Undo remove' : `Remove ${f.name}`} onClick={() => toggleDropFk(tab.id, f.key)} data-testid={`fk-drop-${f.name}`}><Icon name={f.dropped ? 'undo' : 'trash'} /></button>}
                      </div>
                      <div className="st-card-b">{joined(f.columns, search)} → {f.refSchema && f.refSchema !== 'public' ? `${f.refSchema}.` : ''}{f.refTable}.{f.refColumns.join(', ')}</div>
                      <div className="st-card-b muted">delete {f.onDelete || 'NO ACTION'} · update {f.onUpdate || 'NO ACTION'}</div>
                    </div>
                  ))}
                </div>
              </>
            )}
            </div>
          </aside>
        )}
      </div>
      {indexEdit && draft && (
        <IndexDialog
          tab={tab}
          index={indexEdit === 'new' ? null : indexEdit}
          columns={draft.columns.filter((c) => !c.dropped).map((c) => c.name)}
          types={indexTypes}
          onClose={() => setIndexEdit(null)}
        />
      )}
      {fkEdit && draft && <ForeignKeyDialog tab={tab} columns={draft.columns.filter((c) => !c.dropped).map((c) => c.name)} fk={fkEdit === 'new' ? undefined : fkEdit} onClose={() => setFkEdit(null)} />}
      {colEdit && draft && <ColumnDialog tab={tab} column={draft.columns.find((c) => c.key === colEdit.key) ?? colEdit} driver={driver} hasComments={data?.hasComments ?? false} canAuto={caps.auto} typesList={`types-${driver}`} onClose={() => setColEdit(null)} />}
      {tableEdit && draft && <TableDialog tab={tab} draft={draft} onClose={() => setTableEdit(false)} />}
      {preview && <SqlPreviewDialog tab={tab} ops={ops} count={count} onClose={() => setPreview(false)} />}
    </>
  );
}
