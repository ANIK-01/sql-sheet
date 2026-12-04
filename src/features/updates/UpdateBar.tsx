import { useApp } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { installUpdate, openReleaseNotes, remindLater } from './actions';

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

/** The bar under the toolbar when a newer version is out. */
export function UpdateBar() {
  const u = useApp((s) => s.update);
  if (!u) return null;
  const pct = u.total ? Math.min(100, Math.round((u.done / u.total) * 100)) : null;
  return (
    <div className={`update-bar${u.phase === 'failed' ? ' failed' : ''}`} role="status" data-testid="update-bar">
      <Icon name="download" />
      {u.phase === 'available' && (
        <>
          <span className="msg"><b>SQL Sheet {u.version}</b> is available. You have {u.current}.</span>
          <button className="link" onClick={openReleaseNotes}>What’s new</button>
          <span className="grow" />
          <button onClick={remindLater}>Later</button>
          <button className="primary" onClick={installUpdate} data-testid="update-now">Update now</button>
        </>
      )}
      {u.phase === 'downloading' && (
        <>
          <span className="msg">Downloading {u.version}… {u.total ? `${mb(u.done)} of ${mb(u.total)}` : mb(u.done)}</span>
          <span className="bar"><span style={{ width: `${pct ?? 30}%` }} className={pct === null ? 'busy' : ''} /></span>
        </>
      )}
      {u.phase === 'installing' && <span className="msg">Installing {u.version}. SQL Sheet will restart by itself.</span>}
      {u.phase === 'failed' && (
        <>
          <span className="msg">The update could not be installed: {u.error}</span>
          <span className="grow" />
          <button onClick={remindLater}>Close</button>
          <button className="primary" onClick={installUpdate}>Try again</button>
        </>
      )}
    </div>
  );
}
