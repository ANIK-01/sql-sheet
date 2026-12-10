import { useEffect, useMemo, useState } from 'react';
import { api, type FkAction } from '../../api';
import { useApp, type Tab } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { saveFk, type DraftFk } from './draft';

export const ACTIONS: FkAction[] = ['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT'];

/** Add a foreign key: columns here, the table and columns they point at, and what happens on delete/update. */
export function ForeignKeyDialog({ tab, columns, fk, onClose }: { tab: Tab; columns: string[]; fk?: DraftFk; onClose: () => void }) {
  const dbKey = tab.table?.db ?? 'main';
  const all = useApp((s) => s.sources[tab.sourceId]?.dbs?.[dbKey]?.tables);
  const tables = useMemo(() => (all ?? []).filter((t) => t.kind !== 'view'), [all]);
  const [pairs, setPairs] = useState<{ col: string; ref: string }[]>(fk ? fk.columns.map((c, i) => ({ col: c, ref: fk.refColumns[i] ?? '' })) : [{ col: '', ref: '' }]);
  const [target, setTarget] = useState(() => (fk ? (all ?? []).find((t) => t.table.name === fk.refTable && (t.table.schema ?? '') === (fk.refSchema || t.table.schema || ''))?.label ?? fk.refTable : ''));
  const [targetCols, setTargetCols] = useState<string[]>([]);
  const [onDelete, setOnDelete] = useState<FkAction>((fk?.onDelete as FkAction) || 'RESTRICT');
  const [onUpdate, setOnUpdate] = useState<FkAction>((fk?.onUpdate as FkAction) || 'CASCADE');
  const [name, setName] = useState(fk?.name ?? '');
  const [named, setNamed] = useState(!!fk);
  const [sql, setSql] = useState('');
  const [error, setError] = useState('');
  const ref = tables.find((t) => t.label === target)?.table;

  useEffect(() => {
    if (!ref) { setTargetCols([]); return; }
    api.edit.columns(tab.sourceId, ref).then((cols) => {
      setTargetCols(cols.map((c) => c.name));
      // point at the primary key by default
      const pk = cols.filter((c) => c.primary).map((c) => c.name);
      setPairs((p) => p.map((x, i) => ({ ...x, ref: x.ref || pk[i] || '' })));
    }).catch(() => setTargetCols([]));
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = pairs.every((p) => p.col && p.ref) && !!ref && !!name.trim();
  useEffect(() => {
    if (!named) setName(ref && pairs[0].col ? `fk_${tab.table!.name}_${pairs[0].col}`.slice(0, 60) : '');
  }, [ref, pairs, named]); // eslint-disable-line react-hooks/exhaustive-deps
  const op = () => ({ name: name.trim(), columns: pairs.map((p) => p.col), refTable: ref!.name, refSchema: ref!.schema ?? '', refColumns: pairs.map((p) => p.ref), onDelete, onUpdate });
  useEffect(() => {
    setError('');
    if (!ready) { setSql(''); return; }
    const t = setTimeout(() => {
      api.change.preview(tab.sourceId, { kind: 'alterTable', table: tab.table!, ops: [{ kind: 'addForeignKey', ...op() }] }).then((p) => setSql(p.sql)).catch((e) => { setSql(''); setError(String((e as Error).message ?? e)); });
    }, 150);
    return () => clearTimeout(t);
  }, [ready, name, pairs, target, onDelete, onUpdate]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => {
    if (!ready) return;
    const next: DraftFk = { key: fk?.key ?? `new-f:${Date.now()}`, orig: fk?.orig, dropped: false, ...op() };
    saveFk(tab.id, next);
    onClose();
  };
  const set = (i: number, k: 'col' | 'ref', v: string) => setPairs((p) => p.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  return (
    <Dialog title={fk ? `Change foreign key ${fk.orig?.name ?? fk.name}` : `Add foreign key on ${tab.title}`} onClose={onClose} wide>
      <div className="ix-form">
        <span className="muted small">Points at</span>
        <select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="fk-table">
          <option value="">Choose a table…</option>
          {tables.map((t) => <option key={t.label} value={t.label}>{t.label}</option>)}
        </select>
        <span className="muted small">Columns</span>
        <div>
          {pairs.map((p, i) => (
            <div key={i} className="fk-pair">
              <select value={p.col} onChange={(e) => set(i, 'col', e.target.value)} data-testid={`fk-col-${i}`}>
                <option value="">column here…</option>
                {columns.map((c) => <option key={c}>{c}</option>)}
              </select>
              <span className="muted">→</span>
              <select value={p.ref} onChange={(e) => set(i, 'ref', e.target.value)} disabled={!ref} data-testid={`fk-ref-${i}`}>
                <option value="">{ref ? 'column there…' : 'choose a table first'}</option>
                {targetCols.map((c) => <option key={c}>{c}</option>)}
              </select>
              {pairs.length > 1 && <button className="link small" onClick={() => setPairs((x) => x.filter((_, j) => j !== i))}>remove</button>}
            </div>
          ))}
          <button className="link small" onClick={() => setPairs((x) => [...x, { col: '', ref: '' }])}>+ another column</button>
        </div>
        <span className="muted small">On delete</span>
        <select value={onDelete} onChange={(e) => setOnDelete(e.target.value as FkAction)} data-testid="fk-on-delete">{ACTIONS.map((a) => <option key={a}>{a}</option>)}</select>
        <span className="muted small">On update</span>
        <select value={onUpdate} onChange={(e) => setOnUpdate(e.target.value as FkAction)}>{ACTIONS.map((a) => <option key={a}>{a}</option>)}</select>
        <span className="muted small">Name</span>
        <input value={name} onChange={(e) => { setNamed(true); setName(e.target.value); }} spellCheck={false} data-testid="fk-name" />
      </div>
      {error ? <p className="imp-error">{error}</p> : sql && <pre className="ar-sql" data-testid="fk-sql">{sql}</pre>}
      <div className="dlg-actions">
        <span className="muted small">Existing rows must already match, or Apply fails.</span>
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!ready || !!error} onClick={save} data-testid="fk-save">{fk ? 'Keep change' : 'Add to changes'}</button>
      </div>
    </Dialog>
  );
}
