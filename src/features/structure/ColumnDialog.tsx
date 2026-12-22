import { useEffect, useState } from 'react';
import { api, type AlterOp } from '../../api';
import type { Tab } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { editColumn, remember, setAuto, toggleDrop, type DraftColumn } from './draft';
import { allowsUnsigned, isUnsigned, setUnsigned, withoutUnsigned } from './unsigned';

/** The pencil on a column: name, type, NULL, auto, default and comment in one form, with its SQL. */
export function ColumnDialog({ tab, column, driver, hasComments, canAuto, typesList, onClose }: {
  tab: Tab;
  column: DraftColumn;
  driver: string;
  hasComments: boolean;
  canAuto: boolean;
  typesList: string;
  onClose: () => void;
}) {
  const [c, setC] = useState({ ...column });
  const [sql, setSql] = useState('');
  const [error, setError] = useState('');
  const patch = (p: Partial<DraftColumn>) => setC((x) => ({ ...x, ...p }));
  const intType = /int|serial/i.test(c.typeName);
  const mysql = driver === 'mysql';
  const unsigned = isUnsigned(c.typeName);
  const canUnsigned = allowsUnsigned(c.typeName);

  useEffect(() => {
    const spec = { name: c.name, typeName: c.typeName, nullable: c.nullable, defaultSql: c.defaultSql, comment: c.comment, auto: c.auto };
    const op: AlterOp = column.orig ? { kind: 'change', column: column.orig.name, to: spec } : { kind: 'add', to: spec };
    const t = setTimeout(() => {
      api.change.preview(tab.sourceId, { kind: 'alterTable', table: tab.table!, ops: [op] }).then((p) => { setSql(p.sql); setError(''); }).catch((e) => { setSql(''); setError(String((e as Error).message ?? e)); });
    }, 150);
    return () => clearTimeout(t);
  }, [c]); // eslint-disable-line react-hooks/exhaustive-deps

  const keep = () => {
    remember(tab.id);
    if (c.auto !== column.auto) setAuto(tab.id, column.key, c.auto, driver === 'mysql');
    editColumn(tab.id, column.key, { name: c.name, typeName: c.typeName, nullable: c.nullable, defaultSql: c.defaultSql, comment: c.comment, auto: c.auto });
    onClose();
  };

  return (
    <Dialog title={column.orig ? `Column ${column.orig.name}` : 'New column'} onClose={onClose} wide>
      <div className="ix-form">
        <span className="muted small">Name</span>
        <input value={c.name} onChange={(e) => patch({ name: e.target.value })} spellCheck={false} autoFocus data-testid="col-name" />
        <span className="muted small">Type</span>
        <input
          className="mono"
          value={mysql ? withoutUnsigned(c.typeName) : c.typeName}
          list={typesList}
          onChange={(e) => patch({ typeName: mysql ? setUnsigned(e.target.value, unsigned || isUnsigned(e.target.value)) : e.target.value })}
          spellCheck={false}
          data-testid="col-type"
        />
        <span className="muted small">Options</span>
        <div className="col-opts">
          <label><input type="checkbox" checked={c.nullable} disabled={c.auto} onChange={(e) => patch({ nullable: e.target.checked })} />Can be NULL</label>
          {mysql && (
            <label title={canUnsigned ? 'No negative numbers; the top value doubles' : 'MySQL allows unsigned only on number types'} className={canUnsigned ? '' : 'off'}>
              <input type="checkbox" checked={unsigned} disabled={!canUnsigned} onChange={(e) => patch({ typeName: setUnsigned(c.typeName, e.target.checked) })} data-testid="col-unsigned" />
              Unsigned
            </label>
          )}
          {canAuto && (
            <label title={intType ? '' : 'Needs a whole-number type'} className={intType || c.auto ? '' : 'off'}>
              <input type="checkbox" checked={c.auto} disabled={!intType && !c.auto} onChange={(e) => patch({ auto: e.target.checked, ...(e.target.checked ? { defaultSql: null, nullable: false } : {}) })} />
              {driver === 'postgres' ? 'Identity' : 'Auto increment'}
            </label>
          )}
        </div>
        <span className="muted small">Default</span>
        <input className="mono" value={c.defaultSql ?? ''} placeholder={c.auto ? 'fills itself' : "none · as SQL: 'text', 0, CURRENT_TIMESTAMP"} disabled={c.auto} onChange={(e) => patch({ defaultSql: e.target.value === '' ? null : e.target.value })} spellCheck={false} data-testid="col-default" />
        {hasComments && (
          <>
            <span className="muted small">Comment</span>
            <input value={c.comment} onChange={(e) => patch({ comment: e.target.value })} data-testid="col-comment" />
          </>
        )}
      </div>
      {error ? <p className="imp-error">{error}</p> : sql ? <pre className="ar-sql" data-testid="col-sql">{sql}</pre> : null}
      <div className="dlg-actions">
        <button className="danger-btn" onClick={() => { toggleDrop(tab.id, column.key); onClose(); }} data-testid="col-remove"><Icon name="trash" />{column.orig ? 'Remove column' : 'Discard new column'}</button>
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={keep} disabled={!!error || !c.name.trim() || !c.typeName.trim()} data-testid="col-keep">Keep change</button>
      </div>
    </Dialog>
  );
}
