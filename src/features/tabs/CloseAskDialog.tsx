import { get, set, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { closeTab } from './actions';

/** Asked before closing tabs that have structure edits not applied. */
export function CloseAskDialog() {
  const ids = useApp((s) => s.closeAsk);
  if (!ids?.length) return null;
  const names = ids.map((id) => get().tabs.find((t) => t.id === id)?.title).filter(Boolean);
  const keep = () => set({ closeAsk: null });
  const close = () => {
    set({ closeAsk: null });
    ids.forEach((id) => closeTab(id, true));
  };
  return (
    <Dialog title="Close without applying?" onClose={keep}>
      <p>{names.join(', ')} {names.length === 1 ? 'has' : 'have'} structure changes that aren't applied yet. Closing discards them.</p>
      <div className="dlg-actions">
        <span className="spacer" />
        <button onClick={keep} autoFocus>Keep open</button>
        <button className="danger-btn" onClick={close} data-testid="close-discard">Discard and close</button>
      </div>
    </Dialog>
  );
}
