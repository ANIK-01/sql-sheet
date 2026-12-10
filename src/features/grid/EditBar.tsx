import { useEffect, useState } from 'react';
import { api } from '../../api';
import { toast, useApp, type Tab } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { openSqlInQueryTab } from '../tabs/actions';
import { countEdits, discardEdits, editsChange, saveEdits, undoLast } from './edits';

/** Shown while cells are edited: how many, Copy SQL, Preview, Undo, Discard and Save (Ctrl+S). */
export function EditBar({ tab }: { tab: Tab }) {
  const edits = useApp((s) => s.gridEdits[tab.id]);
  const page = useApp((s) => s.pages[tab.id]?.page);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const { cells, rows } = countEdits(edits);

  const sql = async () => {
    const change = page ? editsChange(tab, page) : null;
    if (!change) return '';
    return (await api.change.preview(tab.sourceId, change)).sql;
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    await saveEdits(tab.id);
    setBusy(false);
    setPreview(null);
  };
  useEffect(() => {
    if (!cells) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!cells && !edits?.history.length) return null;
  return (
    <>
      <div className="edit-bar" data-testid="edit-bar">
        <Icon name="pencil" />
        <b>{cells ? `${cells} change${cells === 1 ? '' : 's'} in ${rows} row${rows === 1 ? '' : 's'}` : 'No changes'}</b>
        <span className="spacer" />
        <button disabled={!cells} onClick={() => sql().then((s) => navigator.clipboard.writeText(s)).then(() => toast('SQL copied')).catch((e) => toast(String(e), true))} data-testid="edits-copy"><Icon name="copy" />Copy SQL</button>
        <button disabled={!cells} onClick={() => sql().then(setPreview).catch((e) => toast(String(e), true))} data-testid="edits-preview"><Icon name="code" />Preview</button>
        <button disabled={!edits?.history.length} onClick={() => undoLast(tab.id)} title="Undo the last change" data-testid="edits-undo"><Icon name="undo" />Undo</button>
        <button onClick={() => discardEdits(tab.id)} data-testid="edits-discard">Discard</button>
        <button className="primary" disabled={!cells || busy} onClick={save} title="Save (Ctrl+S)" data-testid="edits-save"><Icon name="check" />{busy ? 'Saving…' : 'Save'}</button>
      </div>
      {preview !== null && (
        <Dialog title={`${rows} UPDATE statement${rows === 1 ? '' : 's'}`} onClose={() => setPreview(null)} wide>
          <pre className="ar-sql st-sql" data-testid="edits-sql">{preview}</pre>
          <p className="muted small">They run together: if one fails, nothing is saved.</p>
          <div className="dlg-actions">
            <button onClick={() => navigator.clipboard.writeText(preview).then(() => toast('SQL copied'))}><Icon name="copy" />Copy</button>
            <button onClick={() => { openSqlInQueryTab(tab, preview); setPreview(null); }}><Icon name="code" />Open in query tab</button>
            <span className="spacer" />
            <button onClick={() => setPreview(null)}>Close</button>
            <button className="primary" onClick={save} disabled={busy}><Icon name="check" />Save</button>
          </div>
        </Dialog>
      )}
    </>
  );
}
