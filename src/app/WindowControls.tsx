import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** On a Mac the window keeps its own red, yellow and green buttons; elsewhere the app draws them. */
export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

/** Minimise, maximise (or restore) and close, at the right end of the top bar. */
export function WindowControls() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (isMac) return;
    const w = getCurrentWindow();
    let stop: (() => void) | undefined;
    const check = () => w.isMaximized().then(setMax).catch(() => {});
    check();
    w.onResized(check).then((u) => (stop = u)).catch(() => {});
    return () => stop?.();
  }, []);
  if (isMac) return null;
  const w = getCurrentWindow();
  return (
    <div className="win-ctl" data-testid="window-controls">
      <button title="Minimise" aria-label="Minimise" onClick={() => w.minimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5h10" /></svg>
      </button>
      <button title={max ? 'Restore' : 'Maximise'} aria-label={max ? 'Restore' : 'Maximise'} onClick={() => w.toggleMaximize()}>
        {max ? (
          <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /></svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10"><path d="M.5.5h9v9h-9z" /></svg>
        )}
      </button>
      <button className="close" title="Close" aria-label="Close" onClick={() => w.close()}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </div>
  );
}

/** The window's title follows the open tab, so the taskbar and Alt+Tab show where you are. */
export function useWindowTitle(title: string) {
  useEffect(() => {
    getCurrentWindow().setTitle(title).catch(() => {});
  }, [title]);
}
