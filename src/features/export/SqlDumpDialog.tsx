import { save } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { useEffect, useMemo, useState } from 'react';
import { api, type DumpInfo, type DumpProgress, type TableInfo, type TableRef } from '../../api';
import { set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { fmt, newId, safeName } from '../../shared/format';

type Phase = 'choose' | 'running' | 'done' | 'failed';
type Content = 'both' | 'structure' | 'data';

const key = (t: TableRef) => `${t.schema ?? ''}.${t.name}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Export as SQL: tables to include, what to write, then progress with Cancel, then where it went. */
export function SqlDumpDialog() {
  const job = useApp((s) => s.sqlDump);
  const src = useApp((s) => (s.sqlDump ? s.sources[s.sqlDump.sourceId] : undefined));
  const [tables, setTables] = useState<TableInfo[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [content, setContent] = useState<Content>('both');
  const [drop, setDrop] = useState(true);
  const [createDb, setCreateDb] = useState(false);
  const [objects, setObjects] = useState(true);
  const [perInsert, setPerInsert] = useState(500);
  const [preview, setPreview] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('choose');
  const [progress, setProgress] = useState<DumpProgress | null>(null);
  const [result, setResult] = useState<DumpInfo | null>(null);
  const [error, setError] = useState('');
  const [jobId] = useState(() => newId('d'));

  useEffect(() => {
    if (!job) return;
    api.browse
      .tables(job.sourceId, job.db)
      .then((list) => {
        setTables(list);
        setPicked(new Set(list.filter((t) => !job.only || key(t.table) === key(job.only)).map((t) => key(t.table))));
      })
      .catch((e) => { setError(errorText(e)); setPhase('failed'); });
  }, [job]);

  const chosen = useMemo(() => (tables ?? []).filter((t) => picked.has(key(t.table))), [tables, picked]);
  const firstTable = chosen.find((t) => t.kind !== 'view');

  // the preview follows the first ticked table and the DROP option
  useEffect(() => {
    if (!job || preview === null || !firstTable) return;
    let live = true;
    api.export.dumpPreview(job.sourceId, firstTable.table, drop).then((s) => live && setPreview(s)).catch((e) => live && setPreview(errorText(e)));
    return () => { live = false; };
  }, [job, firstTable?.label, drop, preview === null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!job || !src) return null;
  const driver = src.info.driver;
  const flat = src.info.flat;
  const what = job.only ? job.only.name : flat ? src.info.label : job.db;
  const close = () => phase !== 'running' && set({ sqlDump: null });
  const toggle = (t: TableInfo) => setPicked((p) => { const n = new Set(p); n.has(key(t.table)) ? n.delete(key(t.table)) : n.add(key(t.table)); return n; });
  const structure = content !== 'data';
  const objectsLabel = driver === 'mysql' ? 'Triggers and stored routines' : driver === 'postgres' ? '' : 'Triggers';

  const run = async () => {
    const base = safeName(job.only ? job.only.name : flat ? src.info.label.replace(/\.[^.]+$/, '') : job.db);
    const path = await save({ title: 'Save SQL file', defaultPath: `${base}.sql`, filters: [{ name: 'SQL file', extensions: ['sql'] }] }).catch(() => null);
    if (!path) return;
    setPhase('running');
    try {
      const r = await api.export.sqlDump(job.sourceId, job.db, {
        tables: chosen.map((t) => t.table),
        structure,
        data: content !== 'structure',
        drop: structure && drop,
        createDatabase: structure && createDb,
        objects: structure && objects && !!objectsLabel,
        rowsPerInsert: perInsert,
      }, path, jobId, setProgress);
      setResult(r);
      setPhase('done');
      toast(`Saved ${what} to ${r.path}`);
    } catch (e) {
      const msg = errorText(e);
      setError(/cancel/i.test(msg) ? 'Export canceled. No file was kept.' : msg);
      setPhase('failed');
    }
  };
  const pct = progress && progress.total ? Math.min(100, (progress.done / progress.total) * 100) : 0;
  const tableCount = chosen.filter((t) => t.kind !== 'view').length;
  const viewCount = chosen.length - tableCount;

  return (
    <Dialog title={`Export ${what} as SQL`} onClose={close} wide>
      {phase === 'choose' && (
        <>
          {!job.only && (
            <>
              <div className="dump-head">
                <span className="muted small">{tables ? `${tableCount} table(s)${viewCount ? `, ${viewCount} view(s)` : ''} of ${tables.length} chosen` : 'Reading tables…'}</span>
                <span className="spacer" />
                <button className="link small" onClick={() => setPicked(new Set((tables ?? []).map((t) => key(t.table))))}>All</button>
                <button className="link small" onClick={() => setPicked(new Set())}>None</button>
              </div>
              <div className="dump-list" data-testid="dump-tables">
                {(tables ?? []).map((t) => (
                  <label key={key(t.table)}>
                    <input type="checkbox" checked={picked.has(key(t.table))} onChange={() => toggle(t)} />
                    <Icon name={t.kind === 'view' ? 'view' : 'table'} />
                    <span className="dump-name">{t.label}</span>
                    <span className="muted small">{t.kind === 'view' ? 'view' : t.rows == null ? '' : `${t.approx ? '~' : ''}${fmt(t.rows)} rows`}</span>
                  </label>
                ))}
              </div>
            </>
          )}
          <div className="seg dump-seg">
            {([['both', 'Structure and data'], ['structure', 'Structure only'], ['data', 'Data only']] as const).map(([v, label]) => (
              <button key={v} className={content === v ? 'on' : ''} onClick={() => setContent(v)} data-testid={`dump-${v}`}>{label}</button>
            ))}
          </div>
          <div className="checks dump-checks">
            <label className={structure ? '' : 'off'}><input type="checkbox" checked={drop} disabled={!structure} onChange={(e) => setDrop(e.target.checked)} />DROP TABLE IF EXISTS first</label>
            {driver === 'mysql' && !flat && !job.only && (
              <label className={structure ? '' : 'off'}><input type="checkbox" checked={createDb} disabled={!structure} onChange={(e) => setCreateDb(e.target.checked)} />CREATE DATABASE and USE</label>
            )}
            {objectsLabel && (
              <label className={structure ? '' : 'off'}><input type="checkbox" checked={objects} disabled={!structure} onChange={(e) => setObjects(e.target.checked)} />{objectsLabel}</label>
            )}
            <label>
              Rows per INSERT
              <select value={perInsert} onChange={(e) => setPerInsert(Number(e.target.value))} disabled={content === 'structure'}>
                {[1, 100, 500, 1000].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
          <p className="muted small dump-note">
            {driver === 'postgres' ? 'Functions and the triggers that call them are not included. ' : ''}
            Table names are written without the database name, so the file loads into any {driver === 'sqlite' ? 'SQLite file' : `${driver === 'mysql' ? 'MySQL' : 'Postgres'} database`}.
          </p>
          {structure && firstTable && (
            <>
              <div className="ar-sql-head">
                <span className="muted small">{preview === null ? 'How tables are made' : `How ${firstTable.label} is made`}</span>
                <span className="spacer" />
                <button className="link small" onClick={() => setPreview(preview === null ? '' : null)} data-testid="dump-preview">{preview === null ? 'Show preview' : 'Hide preview'}</button>
              </div>
              {preview !== null && <pre className="ar-sql dump-sql">{preview || 'Reading…'}</pre>}
            </>
          )}
        </>
      )}
      {phase === 'running' && (
        <div data-testid="dump-progress">
          <p className="imp-line">Writing <b>{progress?.table || what}</b>…</p>
          <div className={`bar${progress?.total ? '' : ' busy'}`}><div style={{ width: `${pct.toFixed(1)}%` }} /></div>
          <p className="muted small">{progress ? `${progress.done} of ${progress.total} tables · ${fmt(progress.rows)} rows` : 'Starting…'}</p>
        </div>
      )}
      {phase === 'done' && result && (
        <p className="imp-line" data-testid="dump-done">
          Saved {fmt(result.tables)} table(s){result.views ? `, ${fmt(result.views)} view(s)` : ''}{result.objects ? `, ${fmt(result.objects)} trigger(s) or routine(s)` : ''} and {fmt(result.rows)} rows
          in {result.seconds < 1 ? 'under a second' : `${result.seconds.toFixed(1)} s`} to <b className="dump-path">{result.path}</b>
        </p>
      )}
      {phase === 'failed' && <pre className="imp-error" data-testid="dump-error">{error}</pre>}
      <div className="dlg-actions">
        <span className="spacer" />
        {phase === 'choose' && (
          <>
            <button onClick={close}>Cancel</button>
            <button className="primary" disabled={!chosen.length} onClick={run} data-testid="dump-run"><Icon name="fileExport" />Export…</button>
          </>
        )}
        {phase === 'running' && <button onClick={() => api.files.cancel(jobId)} data-testid="dump-cancel">Cancel</button>}
        {phase === 'done' && result && <button onClick={() => revealItemInDir(result.path).catch(() => toast('Could not open the folder.', true))}><Icon name="folder" />Show in folder</button>}
        {(phase === 'done' || phase === 'failed') && <button className="primary" onClick={close}>Close</button>}
      </div>
    </Dialog>
  );
}
