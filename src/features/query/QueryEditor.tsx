import { useMemo, useRef, useState } from 'react';
import type { Diagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { checkNow, placeRunError, sqlChecks, type RunError } from './checks';
import { formatEditor } from './format';
import { keymap } from '@codemirror/view';
import { toast } from '../../state/store';
import { patchTab, useApp, type Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { runQuery } from './actions';
import { SqlEditor, type SqlEditorHandle } from './SqlEditor';

export function QueryEditor({ tab }: { tab: Tab }) {
  const src = useApp((s) => s.sources[tab.sourceId]);
  const busy = useApp((s) => !!s.pages[tab.id]?.loading);
  const ref = useRef<SqlEditorHandle>(null);
  const runError = useRef<RunError | null>(null);
  const driver = useRef(src?.info.driver ?? 'mysql');
  driver.current = src?.info.driver ?? 'mysql';
  const [marks, setMarks] = useState<Diagnostic[]>([]);
  const version = useRef(src?.info.version ?? '');
  version.current = src?.info.version ?? '';
  const tidy = (view = ref.current?.view()) => {
    if (!view) return;
    const error = formatEditor(view, driver.current, version.current);
    if (error) toast(`Can't format this SQL: ${error}`, true);
    view.focus();
  };
  const checks = useMemo(
    () => [...sqlChecks(tab.id, () => driver.current, () => runError.current, setMarks), keymap.of([{ key: 'Mod-Shift-f', run: (v) => (tidy(v), true), preventDefault: true }])],
    [tab.id], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const run = async () => {
    const selected = ref.current?.selection() ?? '';
    const text = (selected.trim() ? selected : (useApp.getState().tabs.find((t) => t.id === tab.id)?.sql ?? '')).trim();
    runError.current = null;
    const error = await runQuery(tab.id, text);
    const view = ref.current?.view();
    if (view) {
      // the database's own error, marked where it points
      if (error) runError.current = placeRunError(view, error, text);
      checkNow(view);
    }
  };
  const jump = (d: Diagnostic) => {
    const view = ref.current?.view();
    if (!view) return;
    const len = view.state.doc.length;
    view.dispatch({ selection: { anchor: Math.min(d.from, len), head: Math.min(d.to, len) }, effects: EditorView.scrollIntoView(d.from, { y: 'center' }) });
    view.focus();
  };
  const errors = marks.filter((m) => m.severity === 'error');
  const warnings = marks.filter((m) => m.severity === 'warning');
  // marks can be a moment older than the text: keep positions inside it
  const lineOf = (pos: number) => {
    const doc = ref.current?.view()?.state.doc;
    return doc ? doc.lineAt(Math.min(pos, doc.length)).number : 1;
  };

  return (
    <div className="editor-wrap">
      <SqlEditor ref={ref} value={tab.sql ?? ''} driver={src?.info.driver ?? 'mysql'} onChange={(sql) => patchTab(tab.id, { sql })} onRun={run} extra={checks} />
      {marks.length > 0 && (
        <div className="problems" data-testid="problems">
          {marks.slice(0, 3).map((m, i) => (
            <button key={i} className={`problem ${m.severity}`} onClick={() => jump(m)} title="Go to this spot">
              <span className="dot" />
              <b>Line {lineOf(m.from)}</b>
              <span className="msg">{m.message}</span>
            </button>
          ))}
          {marks.length > 3 && <span className="muted small">and {marks.length - 3} more (hover the marks in the editor)</span>}
        </div>
      )}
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
        <button onClick={() => tidy()} title="Lay out the SQL neatly (Ctrl+Shift+F); works on the selection if there is one" data-testid="format"><Icon name="format" />Format</button>
        {errors.length > 0 && <span className="count error" data-testid="error-count">● {errors.length} error{errors.length === 1 ? '' : 's'}</span>}
        {warnings.length > 0 && <span className="count warning">● {warnings.length} warning{warnings.length === 1 ? '' : 's'}</span>}
        <button className="primary" onClick={run} disabled={busy} data-testid="run"><Icon name="play" />Run</button>
      </div>
    </div>
  );
}
