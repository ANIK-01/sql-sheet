import { set, useApp } from '../state/store';
import { Dialog } from '../shared/Dialog';

const GROUPS: [string, [string, string][]][] = [
  ['Anywhere', [
    ['Go to a table', 'Ctrl+P'],
    ['New query', 'Ctrl+T'],
    ['New connection', 'Ctrl+N'],
    ['Open a file', 'Ctrl+O'],
    ['Next / previous tab', 'Ctrl+Tab · Ctrl+Shift+Tab'],
    ['Go to tab 1–8, last tab', 'Ctrl+1…8 · Ctrl+9'],
    ['Close tab · all tabs', 'Ctrl+W · Ctrl+Shift+W'],
    ['Open the closed tab again', 'Ctrl+Shift+T'],
    ['Search the sidebar', 'Ctrl+K'],
    ['Refresh', 'F5'],
    ['This list', 'F1 · Ctrl+/'],
  ]],
  ['Table', [
    ['Data · Structure', 'Alt+1 · Alt+2'],
    ['Filter rows', 'Ctrl+F'],
    ['Previous / next page', 'Alt+← · Alt+→'],
    ['Move between cells', 'Arrows · Tab · Home · End'],
    ['First / last row', 'Ctrl+↑ · Ctrl+↓'],
    ['Select cells', 'Shift+arrows · Shift+click · drag'],
    ['Select the whole page', 'Ctrl+A'],
    ['Copy cells · with column names', 'Ctrl+C · Ctrl+Shift+C'],
    ['Edit a cell', 'Enter · F2 · double-click'],
    ['Set to NULL', 'Delete'],
    ['Save edits', 'Ctrl+S'],
    ['Column menu', 'Right-click a header'],
  ]],
  ['Query', [
    ['Run (the selection, if any)', 'Ctrl+Enter'],
    ['Suggestions', 'Ctrl+Space'],
    ['Comment lines', 'Ctrl+/'],
    ['Format', 'Ctrl+Shift+F'],
    ['Find and replace', 'Ctrl+F'],
    ['Editor or results full height', 'Ctrl+Shift+↑ · Ctrl+Shift+↓'],
    ['Undo · redo', 'Ctrl+Z · Ctrl+Y'],
  ]],
];

/** F1: every keyboard shortcut, grouped by where it works. */
export function KeysHelp() {
  const open = useApp((s) => s.keysHelp);
  if (!open) return null;
  const close = () => set({ keysHelp: false });
  return (
    <Dialog title="Keyboard shortcuts" onClose={close} wide>
      <div className="keys" data-testid="keys-help">
        {GROUPS.map(([title, rows]) => (
          <section key={title}>
            <h4>{title}</h4>
            {rows.map(([what, keys]) => (
              <div key={what} className="keys-row">
                <span>{what}</span>
                <span className="keys-k">
                  {keys.split(' · ').map((k, i) => (
                    <span key={k}>
                      {i > 0 && <span className="keys-or"> or </span>}
                      {k.split('+').map((p, j) => <kbd key={j}>{p}</kbd>)}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>
      <p className="muted small" style={{ marginTop: 12 }}>On a Mac, Cmd works in place of Ctrl.</p>
    </Dialog>
  );
}
