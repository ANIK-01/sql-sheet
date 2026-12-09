import { useEffect, useState } from 'react';
import { api } from '../../api';
import { toast, type Tab } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { openSqlInQueryTab } from '../tabs/actions';

/** Preview SQL on the structure tab: the statement that makes this table. */
export function SqlPreviewDialog({ tab, onClose }: { tab: Tab; onClose: () => void }) {
  const [sql, setSql] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api.structure.createSql(tab.sourceId, tab.table!).then(setSql).catch((e) => setError(String((e as Error).message ?? e)));
  }, [tab.sourceId, tab.table]);
  return (
    <Dialog title={`SQL for ${tab.title}`} onClose={onClose} wide>
      {error ? <p className="imp-error">{error}</p> : <pre className="ar-sql st-sql" data-testid="structure-sql">{sql || 'Reading…'}</pre>}
      <div className="dlg-actions">
        <button onClick={() => navigator.clipboard.writeText(sql).then(() => toast('SQL copied'))} disabled={!sql}><Icon name="copy" />Copy</button>
        <button onClick={() => { openSqlInQueryTab(tab, sql); onClose(); }} disabled={!sql}><Icon name="code" />Open in query tab</button>
        <span className="spacer" />
        <button className="primary" onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}
