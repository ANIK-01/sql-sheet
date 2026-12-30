import { useEffect, useState } from 'react';
import { updates } from '../api';
import { set, useApp } from '../state/store';
import { Icon } from '../shared/Icon';
import { checkForUpdate } from '../features/updates/actions';
import { ThemePicker } from '../features/settings/ThemePicker';
import { useSourceColor } from '../shared/connColor';

export function StatusBar() {
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  const src = useApp((s) => (tab ? s.sources[tab.sourceId] : undefined));
  const count = useApp((s) => s.sourceOrder.length);
  const stats = useApp((s) => (s.gridStats && s.gridStats.tabId === s.activeTab ? s.gridStats : null));
  const color = useSourceColor(tab?.sourceId);
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  const [version, setVersion] = useState('');
  useEffect(() => {
    updates.currentVersion().then(setVersion).catch(() => {});
  }, []);
  const note =
    tab?.note ||
    (src?.info.temporaryCopy ? 'Viewing a temporary copy. Your file is not changed.' : src?.info.kind === 'file' ? 'Changes from queries are saved straight to the file' : '');
  return (
    <footer className="status" data-testid="status">
      {/* where you are */}
      <span className="st-where" data-testid="st-where">
        {src ? (
          <>
            <span className={`dot${src.info.kind === 'server' ? ' on' : ' file'}`} title={src.info.kind === 'server' ? 'Connected' : 'File'} />
            {color && <span className="conn-mark" style={{ background: color }} />}
            <b>{src.info.label}</b>
            <span className="st-dim">· {src.info.version}{tab?.db && !src.info.flat ? ` · ${tab.db}` : ''}{src.info.viaSsh ? ' · via SSH' : ''}</span>
          </>
        ) : (
          <span className="st-dim">{count ? `${count} open` : 'Nothing open'}</span>
        )}
      </span>
      {/* what you see */}
      {tab?.kind === 'query' && tab.ms !== undefined && (
        <>
          <span className="st-sep" />
          <span className="st-dim">Query took {tab.ms} ms</span>
        </>
      )}
      {/* the selection */}
      {stats && (
        <>
          <span className="st-sep" />
          <span className="sel-stats" data-testid="sel-stats">
            {stats.cells.toLocaleString()} cells
            {stats.nums > 0 && <> · Sum <b>{fmt(stats.sum)}</b> · Avg <b>{fmt(stats.sum / stats.nums)}</b>{stats.nums < stats.cells ? ` (${stats.nums} numbers)` : ''}</>}
          </span>
        </>
      )}
      <span className="note">{note}</span>
      <span className="st-tools">
        <button className="st-btn" title="Keyboard shortcuts (F1)" onClick={() => set({ keysHelp: true })} data-testid="keys-btn">
          <Icon name="keyboard" size={14} />
        </button>
        <ThemePicker />
        <button className="st-btn" title="Check for updates" onClick={() => checkForUpdate(true)} data-testid="check-updates">
          <Icon name="refresh" size={13} />v{version}
        </button>
      </span>
    </footer>
  );
}
