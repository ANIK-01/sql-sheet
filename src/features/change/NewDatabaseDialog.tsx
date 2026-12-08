import { useEffect, useMemo, useState } from 'react';
import { api, type Change, type DatabaseOptions } from '../../api';
import { set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { useDebounced } from '../../shared/useDebounced';
import { openCreatedDatabase } from './actions';

const MYSQL_CHARSETS: Record<string, string[]> = {
  utf8mb4: ['utf8mb4_unicode_ci', 'utf8mb4_general_ci', 'utf8mb4_bin', 'utf8mb4_0900_ai_ci'],
  utf8mb3: ['utf8mb3_unicode_ci', 'utf8mb3_general_ci'],
  latin1: ['latin1_swedish_ci', 'latin1_general_ci', 'latin1_bin'],
  ascii: ['ascii_general_ci', 'ascii_bin'],
};
const PG_ENCODINGS = ['UTF8', 'LATIN1', 'WIN1252', 'SQL_ASCII'];

/** New database: a name plus the options that matter for this server, with the SQL. */
export function NewDatabaseDialog() {
  const sourceId = useApp((s) => s.newDb);
  const src = useApp((s) => (sourceId ? s.sources[sourceId] : undefined));
  const mysql = src?.info.driver === 'mysql';
  const [name, setName] = useState('');
  const [opts, setOpts] = useState<DatabaseOptions>({ charset: mysql ? 'utf8mb4' : '', collation: mysql ? 'utf8mb4_unicode_ci' : '', encoding: mysql ? '' : 'UTF8', owner: '' });
  const [sql, setSql] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => set({ newDb: null });

  const change = useMemo<Change>(() => ({ kind: 'createDatabase', name: name.trim(), options: opts }), [name, opts]);
  const debounced = useDebounced(change, 150);
  useEffect(() => {
    if (!sourceId) return;
    api.change
      .preview(sourceId, debounced)
      .then((p) => { setSql(p.sql); setError(''); })
      .catch((e) => { setSql(''); setError(debounced.kind === 'createDatabase' && debounced.name ? (e instanceof Error ? e.message : String(e)) : ''); });
  }, [debounced, sourceId]);

  if (!sourceId || !src) return null;
  const create = async () => {
    if (busy) return;
    if (!name.trim()) return setError('Enter a database name.');
    setBusy(true);
    try {
      await api.change.apply(sourceId, change);
      close();
      toast(`Database ${name.trim()} created`);
      await openCreatedDatabase(sourceId, name.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const put = (p: Partial<DatabaseOptions>) => setOpts((o) => ({ ...o, ...p }));

  return (
    <Dialog title={`New database on ${src.info.label}`} onClose={close}>
      <div className="form-grid">
        <label className="full">
          <span>Name</span>
          <input autoFocus value={name} placeholder="inventory" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} data-testid="newdb-name" spellCheck={false} />
        </label>
        {mysql ? (
          <>
            <label>
              <span>Character set</span>
              <select value={opts.charset} onChange={(e) => put({ charset: e.target.value, collation: MYSQL_CHARSETS[e.target.value]?.[0] ?? '' })}>
                {Object.keys(MYSQL_CHARSETS).map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>
              <span>Collation</span>
              <select value={opts.collation} onChange={(e) => put({ collation: e.target.value })}>
                <option value="">Server default</option>
                {(MYSQL_CHARSETS[opts.charset] ?? []).map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              <span>Encoding</span>
              <select value={opts.encoding} onChange={(e) => put({ encoding: e.target.value })}>
                <option value="">Server default</option>
                {PG_ENCODINGS.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>
              <span>Owner</span>
              <input value={opts.owner} placeholder="You" onChange={(e) => put({ owner: e.target.value })} spellCheck={false} />
            </label>
          </>
        )}
      </div>
      <div className="ar-sql-head">
        <span className="muted small">SQL preview</span>
        <span className="spacer" />
        {sql && <button className="link small" onClick={() => navigator.clipboard.writeText(sql).then(() => toast('SQL copied'))}>Copy SQL</button>}
      </div>
      <pre className="ar-sql" data-testid="newdb-sql">{sql || ' '}</pre>
      {error && <p className="ar-err">{error}</p>}
      <div className="dlg-actions">
        <span className="spacer" />
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={create} disabled={busy} data-testid="newdb-create">{busy ? 'Creating…' : 'Create database'}</button>
      </div>
    </Dialog>
  );
}
