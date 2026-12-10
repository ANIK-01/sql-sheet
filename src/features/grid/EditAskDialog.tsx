import { get, set, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { countEdits, discardEdits, saveEdits } from './edits';

/** Paging, sorting, filtering or refreshing with unsaved cell edits: save, discard or stay. */
export function EditAskDialog() {
  const ask = useApp((s) => s.editAsk);
  const edits = useApp((s) => (ask ? s.gridEdits[ask.tabId] : undefined));
  if (!ask) return null;
  const { cells } = countEdits(edits);
  const title = get().tabs.find((t) => t.id === ask.tabId)?.title ?? 'This tab';
  const cancel = () => set({ editAsk: null });
  const go = async (save: boolean) => {
    set({ editAsk: null });
    if (save && !(await saveEdits(ask.tabId))) return;
    if (!save) discardEdits(ask.tabId);
    ask.then();
  };
  return (
    <Dialog title="Save your changes first?" onClose={cancel}>
      <p>{title} has {cells} edited cell{cells === 1 ? '' : 's'} that aren't saved. They belong to the rows on this page.</p>
      <div className="dlg-actions">
        <button onClick={cancel}>Cancel</button>
        <span className="spacer" />
        <button className="danger-btn" onClick={() => go(false)} data-testid="ask-discard">Discard</button>
        <button className="primary" onClick={() => go(true)} autoFocus data-testid="ask-save">Save</button>
      </div>
    </Dialog>
  );
}
