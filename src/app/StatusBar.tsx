import { useEffect, useState } from 'react';
import { updates } from '../api';
import { set, useApp } from '../state/store';
import { Icon } from '../shared/Icon';
import { checkForUpdate } from '../features/updates/actions';
import { ThemePicker } from '../features/settings/ThemePicker';

export function StatusBar() {
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  const src = useApp((s) => (tab ? s.sources[tab.sourceId] : undefined));
  const count = useApp((s) => s.sourceOrder.length);
  const stats = useApp((s) => (s.gridStats && s.gridStats.tabId === s.activeTab ? s.gridStats : null));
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
      <span>{src ? `${src.info.label} · ${src.info.version}${src.info.viaSsh ? ' · via SSH tunnel' : ''}` : `${count} open`}</span>
      {tab?.kind === 'query' && tab.ms !== undefined && <span>Query {tab.ms} ms</span>}
      {stats && (
        <span className="sel-stats" data-testid="sel-stats">
          {stats.cells.toLocaleString()} cells
          {stats.nums > 0 && <> · Sum <b>{fmt(stats.sum)}</b> · Avg <b>{fmt(stats.sum / stats.nums)}</b>{stats.nums < stats.cells ? ` (${stats.nums} numbers)` : ''}</>}
        </span>
      )}
      <span className="note">{note}</span>
      <button className="ver keys-btn" title="Keyboard shortcuts (F1)" onClick={() => set({ keysHelp: true })} data-testid="keys-btn">
        <Icon name="keyboard" size={14} />
      </button>
      <button className="ver" title="Check for updates" onClick={() => checkForUpdate(true)} data-testid="check-updates">
        v{version}
      </button>
      <ThemePicker />
    </footer>
  );
}
