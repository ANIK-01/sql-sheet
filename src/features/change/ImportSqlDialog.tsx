import { open } from '@tauri-apps/plugin-dialog';
import { useEffect, useState } from 'react';
import { api, type Progress, type SqlFileInfo, type SqlImportResult } from '../../api';
import { set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { fileName, fmt, newId, size } from '../../shared/format';
import { loadTables } from '../explorer/actions';

type Phase = 'confirm' | 'running' | 'done' | 'failed';

/** Import SQL file: what will run where, then progress with Cancel, then the outcome. */
export function ImportSqlDialog() {
  const job = useApp((s) => s.sqlImport);
  const src = useApp((s) => (job ? s.sources[s.sqlImport!.sourceId] : undefined));
  const [info, setInfo] = useState<SqlFileInfo | null>(null);
  const [phase, setPhase] = useState<Phase>('confirm');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<SqlImportResult | null>(null);
  const [error, setError] = useState('');
  const [importId] = useState(() => newId('q'));
  const close = () => phase !== 'running' && set({ sqlImport: null });

  useEffect(() => {
    if (!job) return;
    api.files.inspectSql(job.sourceId, job.path).then(setInfo).catch((e) => { setError(e instanceof Error ? e.message : String(e)); setPhase('failed'); });
  }, [job]);

  if (!job || !src) return null;
  const where = src.info.flat ? src.info.label : job.db;
  const run = async () => {
    setPhase('running');
    try {
      const r = await api.files.importSql(job.sourceId, src.info.flat ? null : job.db, job.path, importId, setProgress);
      setResult(r);
      setPhase('done');
      toast(`${fileName(job.path)} imported into ${where}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/cancel/i.test(msg) ? 'Import canceled. The statements run before Cancel stay in the database.' : msg);
      setPhase('failed');
    }
    loadTables(job.sourceId, job.db); // show what was made, even part-way
  };
  const pct = progress && progress.total ? Math.min(100, (progress.bytes / progress.total) * 100) : 0;

  return (
    <Dialog title={`Import ${fileName(job.path)}`} onClose={close}>
      {phase === 'confirm' && (
        <>
          <p className="imp-line">
            Runs every statement in the file, in order, in <b>{where}</b>: the tables, rows, indexes, triggers and functions it holds are created there.
          </p>
          <p className="muted small">{info ? `${size(info.size)} · looks like a ${info.dialect} file` : 'Reading the file…'}</p>
          {info?.warning && <p className="addrow-note">{info.warning}</p>}
          {src.info.temporaryCopy && <p className="addrow-note">This file is open as a temporary copy: only the copy changes.</p>}
          <p className="muted small">If a statement fails, the import stops there and says which one. Statements before it stay.</p>
        </>
      )}
      {phase === 'running' && (
        <div data-testid="import-sql-progress">
          <p className="imp-line">Importing into <b>{where}</b>…</p>
          <div className={`bar${progress?.total ? '' : ' busy'}`}><div style={{ width: `${pct.toFixed(1)}%` }} /></div>
          <p className="muted small">{progress ? `${size(progress.bytes)} of ${size(progress.total)} · ${fmt(progress.rows)} statements · ${Math.floor(pct)}%` : 'Starting…'}</p>
        </div>
      )}
      {phase === 'done' && result && (
        <p className="imp-line" data-testid="import-sql-done">
          Done: {fmt(result.statements)} statements in {result.seconds < 1 ? 'under a second' : `${result.seconds.toFixed(1)} s`}
          {result.rows ? `, ${fmt(result.rows)} rows changed` : ''}.{result.note ? ` ${result.note}` : ''}
        </p>
      )}
      {phase === 'failed' && <pre className="imp-error" data-testid="import-sql-error">{error}</pre>}
      <div className="dlg-actions">
        <span className="spacer" />
        {phase === 'confirm' && (
          <>
            <button onClick={close}>Cancel</button>
            <button className="primary" disabled={!info} onClick={run} data-testid="import-sql-run">Import</button>
          </>
        )}
        {phase === 'running' && <button onClick={() => api.files.cancel(importId)} data-testid="import-sql-cancel">Cancel</button>}
        {(phase === 'done' || phase === 'failed') && <button className="primary" onClick={close}>Close</button>}
      </div>
    </Dialog>
  );
}

/** Asks for a .sql file, then opens the import dialog for it. */
export async function pickSqlToImport(sourceId: string, db: string) {
  const path = await open({ multiple: false, title: `Choose a .sql file to import into ${db}`, filters: [{ name: 'SQL file', extensions: ['sql', 'dump', 'txt'] }] }).catch(() => null);
  if (typeof path === 'string') set({ sqlImport: { sourceId, db, path } });
}
