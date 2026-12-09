import { useCallback, useEffect, useState } from 'react';
import { api, type IndexType } from '../../api';
import { patchTab, set, useApp, type MenuItem, type Tab } from '../../state/store';
import { openMenu } from '../../shared/Menu';
import { Icon } from '../../shared/Icon';
import { loadPage } from '../tabs/actions';
import { loadTables } from '../explorer/actions';
import { addColumn, changesOf, discard, editColumn, fieldChanged, indexChanged, fkChanged, moveColumn, planMoves, remember, saveFk, setAuto, setOption, undoOption, toggleDropFk, undoFk, resetDraft, setTableComment, toggleDrop, toggleDropIndex, undoField, undoIndex, undoLast, type DraftColumn, type DraftIndex, type Field } from './draft';
import { IndexDialog } from './IndexDialog';
import { isAuto } from './draft';

const isAutoCol = (c: DraftColumn) => !!c.orig && isAuto(c.orig);
import { ACTIONS, ForeignKeyDialog } from './ForeignKeyDialog';
import { ModeSwitch } from './ModeSwitch';
import { SqlPreviewDialog } from './SqlPreviewDialog';

const TYPES: Record<string, string[]> = {
  mysql: ['int(11)', 'bigint(20)', 'tinyint(1)', 'decimal(10,2)', 'double', 'varchar(255)', 'text', 'longtext', 'date', 'datetime', 'timestamp', 'time', 'json', 'blob'],
  postgres: ['integer', 'bigint', 'smallint', 'numeric(10,2)', 'double precision', 'boolean', 'text', 'character varying(255)', 'date', 'timestamp without time zone', 'timestamp with time zone', 'jsonb', 'uuid', 'bytea'],
  sqlite: ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB'],
};

/** The structure tab: columns (editable), keys, indexes, comments; Preview SQL and Apply. */
export function StructureView({ tab }: { tab: Tab }) {
  const draft = useApp((s) => s.structureDrafts[tab.id]);
  const driver = useApp((s) => s.sources[tab.sourceId]?.info.driver ?? '');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState(false);
  const [indexEdit, setIndexEdit] = useState<DraftIndex | 'new' | null>(null);
  const [addFk, setAddFk] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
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
            loadTables(tab.sourceId, tab.table!.db ?? 'main');
            resetDraft(tab.id, await api.structure.get(tab.sourceId, table), renamed);
          } else load();
          loadPage(tab.id);
        },
      },
    });

  const keyOf = (name: string) => {
    if (!data) return [];
    const tags: { text: string; kind: string }[] = [];
    if (data.indexes.some((i) => i.primary && i.columns.includes(name))) tags.push({ text: 'primary', kind: 'pk' });
    for (const f of data.foreignKeys) {
      const i = f.columns.indexOf(name);
      if (i >= 0) tags.push({ text: `→ ${f.refTable}.${f.refColumns[i]}`, kind: 'fk' });
    }
    if (data.indexes.some((i) => !i.primary && i.unique && i.columns.length === 1 && i.columns[0] === name)) tags.push({ text: 'unique', kind: 'ix' });
    else if (data.indexes.some((i) => !i.primary && i.columns[0] === name)) tags.push({ text: 'index', kind: 'ix' });
    return tags;
  };

  /** A table option (name, engine, collation, next auto ID) with its own undo. */
  const optionInput = (k: 'name' | 'engine' | 'collation' | 'autoIncrement', label: string, list?: string[], listId?: string) => {
    if (!draft) return null;
    const changed = draft.options[k] !== draft.baseOptions[k];
    return (
      <label className="st-opt">
        <span className="muted small">{label}</span>
        <span className={`st-cell${changed ? ' changed' : ''}`}>
          <input className="st-in" value={draft.options[k]} list={listId} spellCheck={false} inputMode={k === 'autoIncrement' ? 'numeric' : undefined}
            onFocus={() => remember(tab.id)} onChange={(e) => setOption(tab.id, { [k]: k === 'autoIncrement' ? e.target.value.replace(/\D/g, '') : e.target.value })} data-testid={`st-opt-${k}`} />
          {changed && <button className="st-undo" title={`Undo: was ${draft.baseOptions[k] || 'empty'}`} onClick={() => undoOption(tab.id, k)}><Icon name="undo" /></button>}
        </span>
        {list && listId && <datalist id={listId}>{list.map((x) => <option key={x} value={x} />)}</datalist>}
      </label>
    );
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

  return (
    <>
      <div className="gridbar">
        <ModeSwitch tab={tab} />
        <span className="muted small">{data ? `${data.columns.length} column${data.columns.length === 1 ? '' : 's'}` : ''}</span>
        <span className="spacer" />
        <button className="icon" onClick={load} disabled={loading} title={count ? 'Refresh: read the structure again (your changes are discarded)' : 'Refresh: read the structure again'} data-testid="refresh-structure"><Icon name="refresh" /></button>
        {editable && <button onClick={() => addColumn(tab.id)} disabled={!data} data-testid="add-column"><Icon name="plus" />Add column</button>}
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
      <div className="st-wrap">
        {error && <div className="grid-error">{error}</div>}
        {draft && data?.hasComments && (
          <div className="st-comment">
            <span className="muted small">Table comment</span>
            <div className={`st-cell st-tc${draft.comment !== data.comment ? ' changed' : ''}`}>
              <input className="st-in" value={draft.comment} placeholder="none" disabled={!editable} onFocus={() => remember(tab.id)} onChange={(e) => setTableComment(tab.id, e.target.value)} data-testid="st-table-comment" />
              {draft.comment !== data.comment && <button className="st-undo" title={`Undo: was ${data.comment || 'empty'}`} onClick={() => undoField(tab.id, '', 'tableComment')}><Icon name="undo" /></button>}
            </div>
          </div>
        )}
        {draft && data && editable && (
          <div className="st-opts" data-testid="structure-options">
            {optionInput('name', 'Table name')}
            {caps.tableOptions && (
              <>
                {optionInput('engine', 'Engine', data.options.engines, 'st-engines')}
                {optionInput('collation', 'Collation', data.options.collations, 'st-collations')}
                {optionInput('autoIncrement', 'Next auto ID')}
              </>
            )}
          </div>
        )}
        {draft && data && (
          <table className="st-grid" data-testid="structure-columns">
            <thead>
              <tr>
                {canMove && <th className="st-grip" />}
                <th>Column</th><th>Type</th><th>Null</th>
                {caps.auto && <th title={driver === 'postgres' ? 'Identity: fills itself with the next number' : 'Auto increment: fills itself with the next number'}>Auto</th>}
                <th title="As SQL: 'text', 0, CURRENT_TIMESTAMP. Empty for no default.">Default</th>
                <th>Key</th>{data.hasComments && <th>Comment</th>}{editable && <th className="st-act" />}
              </tr>
            </thead>
            <tbody>
              {draft.columns.map((c, i) => (
                <tr
                  key={c.key}
                  className={`${c.dropped ? 'dropped' : !c.orig ? 'added' : ''}${dropAt === i && dragKey && dragKey !== c.key ? ' drop-here' : ''}`}
                  onContextMenu={(e) => rowMenu(e, c, i)}
                  onDragOver={(e) => { if (dragKey) { e.preventDefault(); setDropAt(i); } }}
                  onDrop={(e) => { e.preventDefault(); if (dragKey) moveColumn(tab.id, dragKey, i); setDragKey(null); setDropAt(null); }}
                >
                  {canMove && (
                    <td className="st-grip" draggable={!c.dropped} onDragStart={(e) => { setDragKey(c.key); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.key); }} onDragEnd={() => { setDragKey(null); setDropAt(null); }} title="Drag to move, or right-click for Move up / down" data-testid={`st-grip-${c.orig?.name ?? c.key}`}>
                      <Icon name="grip" />
                    </td>
                  )}
                  <td>{cellInput(c, 'name')}{movedKeys.has(c.key) && <span className="st-moved">moved</span>}</td>
                  <td>{cellInput(c, 'typeName', { mono: true, list: `types-${driver}`, placeholder: 'type' })}</td>
                  <td>
                    <div className={`st-cell${fieldChanged(c, 'nullable') ? ' changed' : ''}`}>
                      <input type="checkbox" checked={c.nullable} disabled={!editable || c.dropped} title="Can be NULL" onChange={(e) => { remember(tab.id); editColumn(tab.id, c.key, { nullable: e.target.checked }); }} data-testid={`st-nullable-${c.orig?.name ?? c.key}`} />
                      {fieldChanged(c, 'nullable') && <button className="st-undo" title={`Undo: was ${c.orig!.nullable ? 'NULL allowed' : 'NOT NULL'}`} onClick={() => undoField(tab.id, c.key, 'nullable')}><Icon name="undo" /></button>}
                    </div>
                  </td>
                  {caps.auto && (
                    <td>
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
                  <td>
                    {cellInput(c, 'defaultSql', { mono: true, placeholder: c.auto ? '' : c.orig && !/auto|identity|serial/i.test(c.orig.extra) ? c.orig.extra || 'none' : 'none' })}
                  </td>
                  <td>{c.orig ? keyOf(c.orig.name).map((k) => <span key={k.text} className={`st-key ${k.kind}`}>{k.text}</span>) : <span className="st-key new">new</span>}</td>
                  {data.hasComments && <td>{cellInput(c, 'comment', { placeholder: '' })}</td>}
                  {editable && (
                    <td className="st-act">
                      <button className="st-undo" title={c.dropped ? 'Undo remove' : c.orig ? `Remove ${c.orig.name}` : 'Remove this new column'} onClick={() => toggleDrop(tab.id, c.key)} data-testid={`st-drop-${c.orig?.name ?? c.key}`}>
                        <Icon name={c.dropped ? 'undo' : 'trash'} />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <datalist id={`types-${driver}`}>{(TYPES[driver] ?? []).map((t) => <option key={t} value={t} />)}</datalist>
        {draft && data && (
          <>
            <div className="st-sec">
              <h4><Icon name="key" />Indexes</h4>
              <span className="spacer" />
              {editable && <button onClick={() => setIndexEdit('new')} data-testid="add-index"><Icon name="plus" />Add index</button>}
            </div>
            <table className="st-grid st-ix" data-testid="structure-indexes">
              <thead><tr><th>Name</th><th>Columns</th><th>Kind</th>{editable && <th className="st-act2" />}</tr></thead>
              <tbody>
                {draft.indexes.length === 0 && <tr><td colSpan={4} className="muted">No indexes</td></tr>}
                {draft.indexes.map((i) => (
                  <tr key={i.key} className={i.dropped ? 'dropped' : !i.orig ? 'added' : indexChanged(i) ? 'changed' : ''}>
                    <td className="st-ixname">{i.name}</td>
                    <td>{i.columns.map((c) => <span key={c} className="st-key">{c.replace(/ DESC$/, ' ↓')}</span>)}</td>
                    <td>{i.type === 'primary' ? <span className="st-key pk">primary</span> : i.type === 'fulltext' ? 'full text' : i.type}</td>
                    {editable && (
                      <td className="st-act2">
                        {!i.dropped && (i.type !== 'primary' || caps.primaryKey) && <button className="st-undo" title="Change" onClick={() => setIndexEdit(i)} data-testid={`ix-edit-${i.name}`}><Icon name="pencil" /></button>}
                        {indexChanged(i) && <button className="st-undo" title="Undo: put the index back as it is" onClick={() => undoIndex(tab.id, i.key)}><Icon name="undo" /></button>}
                        {(i.type !== 'primary' || caps.primaryKey || i.dropped) && (
                          <button className="st-undo" title={i.dropped ? 'Undo remove' : `Remove ${i.name}`} onClick={() => toggleDropIndex(tab.id, i.key)} data-testid={`ix-drop-${i.name}`}><Icon name={i.dropped ? 'undo' : 'trash'} /></button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {draft && data && (draft.fks.length > 0 || (editable && caps.foreignKeys)) && (
          <>
            <div className="st-sec">
              <h4><Icon name="link" />Foreign keys</h4>
              <span className="spacer" />
              {editable && caps.foreignKeys && <button onClick={() => setAddFk(true)} data-testid="add-fk"><Icon name="plus" />Add foreign key</button>}
            </div>
            <table className="st-grid st-ix" data-testid="structure-fks">
              <thead><tr><th>Name</th><th>Columns</th><th>Points at</th><th>On delete</th><th>On update</th>{editable && caps.foreignKeys && <th className="st-act2" />}</tr></thead>
              <tbody>
                {draft.fks.length === 0 && <tr><td colSpan={6} className="muted">No foreign keys</td></tr>}
                {draft.fks.map((f) => {
                  const can = editable && caps.foreignKeys && !f.dropped;
                  const rule = (k: 'onDelete' | 'onUpdate') => (
                    <td className={f.orig && f[k] !== f.orig[k] && !f.dropped ? 'st-chg' : ''}>
                      {can ? (
                        <select className="st-sel" value={f[k]} onChange={(e) => saveFk(tab.id, { ...f, [k]: e.target.value })} data-testid={`fk-${k}-${f.name}`}>
                          {ACTIONS.map((a) => <option key={a}>{a}</option>)}
                        </select>
                      ) : f[k]}
                    </td>
                  );
                  return (
                    <tr key={f.key} className={f.dropped ? 'dropped' : !f.orig ? 'added' : ''}>
                      <td className="st-ixname">{f.name}</td>
                      <td>{f.columns.join(', ')}</td>
                      <td>{f.refSchema && f.refSchema !== 'public' ? `${f.refSchema}.` : ''}{f.refTable} ({f.refColumns.join(', ')})</td>
                      {rule('onDelete')}
                      {rule('onUpdate')}
                      {editable && caps.foreignKeys && (
                        <td className="st-act2">
                          {fkChanged(f) && <button className="st-undo" title="Undo: put the key back as it is" onClick={() => undoFk(tab.id, f.key)}><Icon name="undo" /></button>}
                          <button className="st-undo" title={f.dropped ? 'Undo remove' : `Remove ${f.name}`} onClick={() => toggleDropFk(tab.id, f.key)} data-testid={`fk-drop-${f.name}`}><Icon name={f.dropped ? 'undo' : 'trash'} /></button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
        {!data && !error && <div className="grid-empty">Reading structure…</div>}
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
      {addFk && draft && <ForeignKeyDialog tab={tab} columns={draft.columns.filter((c) => !c.dropped).map((c) => c.name)} onClose={() => setAddFk(false)} />}
      {preview && <SqlPreviewDialog tab={tab} ops={ops} count={count} onClose={() => setPreview(false)} />}
    </>
  );
}
