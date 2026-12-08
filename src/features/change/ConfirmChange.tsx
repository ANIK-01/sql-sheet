import { useEffect, useState } from 'react';
import { api, type ChangePreview } from '../../api';
import { set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';

/** Confirms a change that removes something: shows what is lost and the SQL, and for big
 *  losses asks for the name (or row count) to be typed before the button works. */
export function ConfirmChange() {
  const c = useApp((s) => s.confirm);
  const temp = useApp((s) => (c ? s.sources[c.sourceId]?.info.temporaryCopy : false));
  const [preview, setPreview] = useState<ChangePreview | null>(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => set({ confirm: null });

  useEffect(() => {
    if (!c) return;
    api.change.preview(c.sourceId, c.change).then(setPreview).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [c]);

  if (!c) return null;
  const ready = !!preview && (c.typeToConfirm === null || typed.trim() === c.typeToConfirm);
  const run = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const r = await api.change.apply(c.sourceId, c.change);
      close();
      const msg = c.done.replace('{n}', r.affected.toLocaleString());
      toast(r.note ? `${msg}. ${r.note}` : msg);
      c.after?.(r.affected);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog title={c.title} onClose={close}>
      <div className="danger-box" data-testid="confirm-warning">{c.warning}</div>
      {temp && <p className="addrow-note">This file is open as a temporary copy: only the copy changes.</p>}
      {preview?.note && <p className="muted small" style={{ margin: '8px 0 0' }}>{preview.note}</p>}
      <div className="ar-sql-head">
        <span className="muted small">SQL</span>
        <span className="spacer" />
        {preview && <button className="link small" onClick={() => navigator.clipboard.writeText(preview.sql).then(() => toast('SQL copied'))}>Copy SQL</button>}
      </div>
      <pre className="ar-sql" data-testid="confirm-sql">{preview?.sql ?? (error ? '' : 'Preparing…')}</pre>
      {c.typeToConfirm !== null && (
        <label className="type-confirm">
          <span>Type <b>{c.typeToConfirm}</b> to confirm</span>
          <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && run()} data-testid="confirm-type" spellCheck={false} />
        </label>
      )}
      {error && <p className="ar-err" data-testid="confirm-error">{error}</p>}
      <div className="dlg-actions">
        <span className="spacer" />
        <button onClick={close}>Cancel</button>
        <button className="danger-btn" disabled={!ready || busy} onClick={run} data-testid="confirm-run">
          {busy ? 'Working…' : c.button}
        </button>
      </div>
    </Dialog>
  );
}
