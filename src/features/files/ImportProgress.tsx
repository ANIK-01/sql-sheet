import { useApp } from '../../state/store';
import { fileName, fmt, size } from '../../shared/format';
import { cancelImport } from './actions';

/** Progress of opening a big .sql / CSV / XLSX file, with Cancel. */
export function ImportProgress() {
  const job = useApp((s) => s.importJob);
  if (!job) return null;
  const p = job.progress;
  const known = !!p && p.total > 0 && p.bytes > 0;
  const pct = known ? Math.min(100, (p!.bytes / p!.total) * 100) : 0;
  return (
    <div className="progress" role="status" aria-live="polite" data-testid="progress">
      <div className="pg-top">
        <b>Opening {fileName(job.file)}</b>
        <button onClick={cancelImport}>Cancel</button>
      </div>
      <div className={`bar${known ? '' : ' busy'}`}><div style={{ width: `${pct.toFixed(1)}%` }} /></div>
      <div className="pg-text">
        {!p ? 'Starting…' : known ? `${size(p.bytes)} of ${size(p.total)} · ${fmt(p.rows)} rows · ${Math.floor(pct)}%` : `${fmt(p.rows)} rows`}
      </div>
    </div>
  );
}
