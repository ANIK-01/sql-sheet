import { useEffect, useState } from 'react';
import { api, type AlterOp } from '../../api';
import { toast, type Tab } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { openSqlInQueryTab } from '../tabs/actions';

/** Preview SQL on the structure tab: the pending changes, or the statement that makes the table. */
export function SqlPreviewDialog({ tab, ops, count, onClose }: { tab: Tab; ops: AlterOp[]; count: number; onClose: () => void }) {
  const [which, setWhich] = useState<'changes' | 'create'>(count ? 'changes' : 'create');
  const [sql, setSql] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setSql('');
    setError('');
    const job = which === 'changes' ? api.change.preview(tab.sourceId, { kind: 'alterTable', table: tab.table!, ops }).then((p) => p.sql) : api.structure.createSql(tab.sourceId, tab.table!);
    job.then(setSql).catch((e) => setError(String((e as Error).message ?? e)));
  }, [which]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog title={`SQL for ${tab.title}`} onClose={onClose} wide>
      {count > 0 && (
        <span className="mode-switch st-which">
          <button className={which === 'changes' ? 'on' : ''} onClick={() => setWhich('changes')}>Changes ({count})</button>
          <button className={which === 'create' ? 'on' : ''} onClick={() => setWhich('create')}>CREATE TABLE</button>
        </span>
      )}
      {error ? <p className="imp-error" data-testid="structure-sql-error">{error}</p> : <pre className="ar-sql st-sql" data-testid="structure-sql">{sql || 'Reading…'}</pre>}
      <div className="dlg-actions">
        <button onClick={() => navigator.clipboard.writeText(sql).then(() => toast('SQL copied'))} disabled={!sql}><Icon name="copy" />Copy</button>
        <button onClick={() => { openSqlInQueryTab(tab, sql); onClose(); }} disabled={!sql}><Icon name="code" />Open in query tab</button>
        <span className="spacer" />
        <button className="primary" onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}
