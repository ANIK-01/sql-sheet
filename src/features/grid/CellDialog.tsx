import { set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';

export function CellDialog() {
  const cell = useApp((s) => s.cell);
  if (!cell) return null;
  const close = () => set({ cell: null });
  return (
    <Dialog title={cell.title} onClose={close} wide>
      <pre className="cell-body">{cell.text}</pre>
      <div className="dlg-actions">
        <span className="muted small">{cell.meta}</span>
        <span className="spacer" />
        <button onClick={() => navigator.clipboard.writeText(cell.text).then(() => toast('Copied'))}>Copy</button>
        <button className="primary" onClick={close} autoFocus>Close</button>
      </div>
    </Dialog>
  );
}
