import { useEffect, useState } from 'react';
import { api, type IndexType } from '../../api';
import { type Tab } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { saveIndex, type DraftIndex } from './draft';

const LABEL: Record<IndexType, string> = { index: 'Index', unique: 'Unique', fulltext: 'Full text', primary: 'Primary key' };

/** Add an index, or change one (it is dropped and made again on Apply). */
export function IndexDialog({ tab, index, columns, types, onClose }: { tab: Tab; index: DraftIndex | null; columns: string[]; types: IndexType[]; onClose: () => void }) {
  const [name, setName] = useState(index?.name ?? '');
  const [type, setType] = useState<IndexType>(index?.type ?? 'index');
  const [cols, setCols] = useState<string[]>(index?.columns ?? []);
  const [sql, setSql] = useState('');
  const [error, setError] = useState('');
  const base = (c: string) => c.replace(/ DESC$/, '');
  // a name follows the columns until it is typed
  const [named, setNamed] = useState(!!index);
  useEffect(() => {
    if (!named) setName(cols.length ? `idx_${cols.map(base).join('_')}`.slice(0, 60) : '');
  }, [cols, named]);
  useEffect(() => {
    setError('');
    if (!cols.length) { setSql(''); return; }
    const t = setTimeout(() => {
      api.change
        .preview(tab.sourceId, { kind: 'alterTable', table: tab.table!, ops: [{ kind: 'addIndex', name: type === 'primary' ? '' : name, indexType: type, columns: cols }] })
        .then((p) => setSql(p.sql))
        .catch((e) => { setSql(''); setError(String((e as Error).message ?? e)); });
    }, 150);
    return () => clearTimeout(t);
  }, [name, type, cols]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (i: number, by: number) => setCols((c) => { const n = [...c]; const [x] = n.splice(i, 1); n.splice(i + by, 0, x); return n; });
  const flip = (i: number) => setCols((c) => c.map((x, k) => (k === i ? (x.endsWith(' DESC') ? base(x) : `${x} DESC`) : x)));
  const free = columns.filter((c) => !cols.some((x) => base(x) === c));
  const save = () => {
    if (!cols.length || (type !== 'primary' && !name.trim())) return;
    saveIndex(tab.id, { key: index?.key ?? `new-i:${Date.now()}`, orig: index?.orig, name: type === 'primary' ? index?.orig?.name ?? 'PRIMARY' : name.trim(), type, columns: cols, dropped: false });
    onClose();
  };

  return (
    <Dialog title={index ? `Change index ${index.orig?.name ?? index.name}` : `Add index on ${tab.title}`} onClose={onClose} wide>
      <div className="ix-form">
        <span className="muted small">Kind</span>
        <span className="mode-switch">
          {types.map((t) => <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(t)} data-testid={`ix-type-${t}`}>{LABEL[t]}</button>)}
        </span>
        {type !== 'primary' && (
          <>
            <span className="muted small">Name</span>
            <input value={name} onChange={(e) => { setNamed(true); setName(e.target.value); }} spellCheck={false} data-testid="ix-name" />
          </>
        )}
        <span className="muted small">Columns</span>
        <div>
          <div className="ix-cols">
            {cols.map((c, i) => (
              <span key={base(c)} className="ix-chip">
                <button className="link" title="Move left" disabled={i === 0} onClick={() => move(i, -1)}>‹</button>
                <b>{base(c)}</b>
                {type !== 'fulltext' && <button className="link small" title="Sort order in the index" onClick={() => flip(i)}>{c.endsWith(' DESC') ? '↓ desc' : '↑ asc'}</button>}
                <button className="link" title="Move right" disabled={i === cols.length - 1} onClick={() => move(i, 1)}>›</button>
                <button className="link" title="Remove" onClick={() => setCols((x) => x.filter((_, k) => k !== i))}><Icon name="x" /></button>
              </span>
            ))}
          </div>
          {free.length > 0 && (
            <select value="" onChange={(e) => e.target.value && setCols((c) => [...c, e.target.value])} data-testid="ix-add-column">
              <option value="">+ add column</option>
              {free.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
        </div>
      </div>
      {error ? <p className="imp-error">{error}</p> : sql && <pre className="ar-sql" data-testid="ix-sql">{sql}</pre>}
      <div className="dlg-actions">
        <span className="muted small">Nothing changes until you click Apply.</span>
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!cols.length || (type !== 'primary' && !name.trim()) || !!error} onClick={save} data-testid="ix-save">{index ? 'Keep change' : 'Add to changes'}</button>
      </div>
    </Dialog>
  );
}
