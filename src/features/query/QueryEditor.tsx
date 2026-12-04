import { useRef } from 'react';
import { patchTab, useApp, type Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { runQuery } from './actions';

export function QueryEditor({ tab }: { tab: Tab }) {
  const src = useApp((s) => s.sources[tab.sourceId]);
  const busy = useApp((s) => !!s.pages[tab.id]?.loading);
  const ref = useRef<HTMLTextAreaElement>(null);

  const run = () => {
    const ed = ref.current;
    if (!ed) return;
    const selected = ed.value.slice(ed.selectionStart, ed.selectionEnd);
    runQuery(tab.id, selected.trim() ? selected : ed.value);
  };

  return (
    <div className="editor-wrap">
      <textarea
        ref={ref}
        className="editor"
        spellCheck={false}
        autoFocus
        placeholder="SELECT * FROM table_name LIMIT 100;"
        value={tab.sql ?? ''}
        onChange={(e) => patchTab(tab.id, { sql: e.target.value })}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            run();
          } else if (e.key === 'Tab' && !e.shiftKey) {
            e.preventDefault();
            const ed = e.currentTarget;
            ed.setRangeText('  ', ed.selectionStart, ed.selectionEnd, 'end');
            patchTab(tab.id, { sql: ed.value });
          }
        }}
      />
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
