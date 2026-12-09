import { useCallback, useEffect, useState } from 'react';
import { api, type TableStructure } from '../../api';
import type { Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { ModeSwitch } from './ModeSwitch';
import { SqlPreviewDialog } from './SqlPreviewDialog';

/** The structure tab: columns with type, NULL, default, key and comment; indexes and foreign keys. */
export function StructureView({ tab }: { tab: Tab }) {
  const [data, setData] = useState<TableStructure | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      await api.browse.refresh(tab.sourceId).catch(() => undefined);
      setData(await api.structure.get(tab.sourceId, tab.table!));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, [tab.sourceId, tab.table]);
  useEffect(() => { load(); }, [load]);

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

  return (
    <>
      <div className="gridbar">
        <ModeSwitch tab={tab} />
        <span className="muted small">{data ? `${data.columns.length} column${data.columns.length === 1 ? '' : 's'}` : ''}</span>
        <span className="spacer" />
        <button className="icon" onClick={load} disabled={loading} title="Refresh: read the structure again" data-testid="refresh-structure"><Icon name="refresh" /></button>
        <button onClick={() => setPreview(true)} data-testid="preview-sql"><Icon name="code" />Preview SQL</button>
      </div>
      <div className="st-wrap">
        {error && <div className="grid-error">{error}</div>}
        {data?.hasComments && (
          <div className="st-comment"><span className="muted small">Table comment</span><span>{data.comment || <i className="muted">none</i>}</span></div>
        )}
        {data && (
          <table className="st-grid" data-testid="structure-columns">
            <thead>
              <tr><th>Column</th><th>Type</th><th>Null</th><th>Default</th><th>Key</th>{data.hasComments && <th>Comment</th>}</tr>
            </thead>
            <tbody>
              {data.columns.map((c) => (
                <tr key={c.name}>
                  <td className="st-name">{c.name}</td>
                  <td className="mono">{c.typeName}</td>
                  <td>{c.nullable ? 'yes' : 'no'}</td>
                  <td className="mono">{c.default ?? (c.extra ? '' : <span className="muted">none</span>)}{c.extra && <span className="st-extra">{c.extra}</span>}</td>
                  <td>{keyOf(c.name).map((k) => <span key={k.text} className={`st-key ${k.kind}`}>{k.text}</span>)}</td>
                  {data.hasComments && <td className="st-c">{c.comment}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && (data.indexes.length > 0 || data.foreignKeys.length > 0) && (
          <div className="st-lists">
            {data.indexes.length > 0 && (
              <div>
                <h4>Indexes</h4>
                {data.indexes.map((i) => (
                  <div key={i.name} className="st-line"><b>{i.name}</b> ({i.columns.join(', ')}){i.primary ? ' · primary key' : i.unique ? ' · unique' : ''}</div>
                ))}
              </div>
            )}
            {data.foreignKeys.length > 0 && (
              <div>
                <h4>Foreign keys</h4>
                {data.foreignKeys.map((f) => (
                  <div key={f.name} className="st-line"><b>{f.name}</b> ({f.columns.join(', ')}) → {f.refTable} ({f.refColumns.join(', ')})</div>
                ))}
              </div>
            )}
          </div>
        )}
        {!data && !error && <div className="grid-empty">Reading structure…</div>}
      </div>
      {preview && <SqlPreviewDialog tab={tab} onClose={() => setPreview(false)} />}
    </>
  );
}
