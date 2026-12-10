import { useRef } from 'react';
import { patchTab, useApp, type Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { runQuery } from './actions';
import { SqlEditor, type SqlEditorHandle } from './SqlEditor';

export function QueryEditor({ tab }: { tab: Tab }) {
  const src = useApp((s) => s.sources[tab.sourceId]);
  const busy = useApp((s) => !!s.pages[tab.id]?.loading);
  const ref = useRef<SqlEditorHandle>(null);

  const run = () => {
    const selected = ref.current?.selection() ?? '';
    runQuery(tab.id, selected.trim() ? selected : (useApp.getState().tabs.find((t) => t.id === tab.id)?.sql ?? ''));
  };

  return (
    <div className="editor-wrap">
      <SqlEditor ref={ref} value={tab.sql ?? ''} driver={src?.info.driver ?? 'mysql'} onChange={(sql) => patchTab(tab.id, { sql })} onRun={run} />
      <div className="editor-bar">
        {src && !src.info.flat && (
          <select value={tab.db ?? ''} title="Database to run on" onChange={(e) => patchTab(tab.id, { db: e.target.value })}>
            {src.dbOrder.map((d) => <option key={d}>{d}</option>)}
          </select>
        )}
        <span className="muted small">
          Ctrl+Enter to run · select text to run only that part
          {src?.info.temporaryCopy ? ' · runs on a temporary copy, your file is not changed' : ''}
        </span>
        <span className="spacer" />
        <button className="primary" onClick={run} disabled={busy} data-testid="run"><Icon name="play" />Run</button>
      </div>
    </div>
  );
}
