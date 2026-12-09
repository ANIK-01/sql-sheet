import { useEffect, useMemo, useState } from 'react';
import { api, type Change, type Column } from '../../api';
import { get, set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { useDebounced } from '../../shared/useDebounced';
import { loadPage } from '../tabs/actions';

const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied`));

/** A cell's full value. Table cells can be changed here: the UPDATE appears once the value differs. */
export function CellDialog() {
  const cell = useApp((s) => s.cell);
  if (!cell) return null;
  return cell.edit ? <EditCell key={`${cell.edit.tabId}:${cell.meta}:${cell.title}`} /> : <ViewCell />;
}

function ViewCell() {
  const cell = useApp((s) => s.cell)!;
  const close = () => set({ cell: null });
  return (
    <Dialog title={cell.title} onClose={close} wide>
      <pre className="cell-body">{cell.text}</pre>
      <div className="dlg-actions">
        <span className="muted small">{cell.meta}</span>
        <span className="spacer" />
        <button onClick={() => copy(cell.text, 'Value')}>Copy</button>
        <button className="primary" onClick={close} autoFocus>Close</button>
      </div>
    </Dialog>
  );
}

function EditCell() {
  const cell = useApp((s) => s.cell)!;
  const edit = cell.edit!;
  const tab = useApp((s) => s.tabs.find((t) => t.id === edit.tabId));
  const [text, setText] = useState(edit.value ?? '');
  const [isNull, setNull] = useState(edit.value === null);
  const [col, setCol] = useState<Column | null>(null);
  const [sql, setSql] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const changed = isNull !== (edit.value === null) || (!isNull && text !== (edit.value ?? ''));
  const value = isNull ? null : text;
  const change = useMemo<Change | null>(
    () => (tab?.table && changed ? { kind: 'updateCell', table: tab.table, columns: edit.columns, row: edit.row, column: edit.column, value } : null),
    [tab?.table, changed, value], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const pending = useDebounced(change, 200);

  useEffect(() => {
    if (tab?.table) api.edit.columns(tab.sourceId, tab.table).then((cols) => setCol(cols.find((c) => c.name === edit.column) ?? null)).catch(() => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the UPDATE follows the value; nothing is shown while it equals what the cell holds
  useEffect(() => {
    setError('');
    if (!pending || !tab) { setSql(''); return; }
    let live = true;
    api.change.preview(tab.sourceId, pending).then((p) => { if (live) { setSql(p.sql); setNote(p.note); } }).catch((e) => live && (setSql(''), setError(String((e as Error).message ?? e))));
    return () => { live = false; };
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!tab?.table) return null;
  const close = () => !busy && set({ cell: null });
  const undo = () => { setText(edit.value ?? ''); setNull(edit.value === null); };
  const save = async () => {
    if (!change || busy) return;
    setBusy(true);
    try {
      const r = await api.change.apply(tab.sourceId, change);
      if (r.note) toast(r.note, r.affected === 0);
      else toast(`${edit.column} updated`);
      set({ cell: null });
      loadPage(tab.id);
      if (get().selection[tab.id]) set((s) => ({ selection: { ...s.selection, [tab.id]: [] } }));
    } catch (e) {
      setError((e as Error).message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  const shownSql = changed ? sql : '';

  return (
    <Dialog title={`${cell.title} · ${cell.meta.split(' · ')[0]}`} onClose={close} wide>
      <div className="cell-head">
        <span className="muted small">
          {col ? `${col.typeName}${col.nullable ? ' · can be NULL' : ''}` : cell.meta.split(' · ').slice(1, 2).join('')}
          {changed && <> · was: <b className="cell-was">{edit.value === null ? 'NULL' : edit.value.length > 60 ? `${edit.value.slice(0, 60)}…` : edit.value || "''"}</b></>}
        </span>
        <span className="spacer" />
        {changed && <button className="icon" title="Undo: put the old value back" onClick={undo} data-testid="cell-undo"><Icon name="undo" /></button>}
      </div>
      <textarea
        className={`cell-edit${isNull ? ' is-null' : ''}${changed ? ' changed' : ''}`}
        value={isNull ? '' : text}
        placeholder={isNull ? 'NULL' : ''}
        spellCheck={false}
        autoFocus
        onChange={(e) => { setNull(false); setText(e.target.value); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } }}
        data-testid="cell-edit"
      />
      <div className="cell-tools">
        {(col?.nullable ?? true) && !isNull && <button onClick={() => setNull(true)} data-testid="cell-null">Set NULL</button>}
        <button onClick={() => copy(isNull ? 'NULL' : text, 'Value')}><Icon name="copy" />Copy value</button>
        {!changed && <span className="muted small">Type to change the value.</span>}
      </div>
      {changed && (
        <>
          <pre className="ar-sql cell-sql" data-testid="cell-sql">{shownSql || '…'}</pre>
          {note && !note.includes('primary key') ? <p className="muted small cell-note">{note}</p> : null}
        </>
      )}
      {error && <p className="imp-error" data-testid="cell-error">{error}</p>}
      <div className="dlg-actions">
        {changed && <button onClick={() => copy(shownSql, 'SQL')} disabled={!shownSql}><Icon name="copy" />Copy SQL</button>}
        <span className="spacer" />
        {changed ? (
          <>
            <button onClick={close}>Cancel</button>
            <button className="primary" onClick={save} disabled={busy || !!error} title="Save (Ctrl+Enter)" data-testid="cell-save"><Icon name="check" />{busy ? 'Saving…' : 'Save'}</button>
          </>
        ) : (
          <button className="primary" onClick={close}>Close</button>
        )}
      </div>
    </Dialog>
  );
}
