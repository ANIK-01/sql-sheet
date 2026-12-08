import { api } from '../../api';
import { get, toast, useApp, type Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { askDeleteRows } from '../change/actions';
import { clearPicked } from './selection';

/** Shown while rows are ticked: how many, Clear, Copy SQL and Delete. */
export function SelectionBar({ tab }: { tab: Tab }) {
  const n = useApp((s) => s.selection[tab.id]?.length ?? 0);
  if (!n) return null;
  const copySql = async () => {
    const page = get().pages[tab.id]?.page;
    if (!page || !tab.table) return;
    const rows = (get().selection[tab.id] ?? []).map((i) => page.rows[i]);
    try {
      const p = await api.change.preview(tab.sourceId, { kind: 'deleteRows', table: tab.table, columns: page.columns, rows });
      await navigator.clipboard.writeText(p.sql);
      toast('SQL copied');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };
  return (
    <div className="selbar" data-testid="selection-bar">
      <b>{n} row{n === 1 ? '' : 's'} selected</b>
      <button className="link small" onClick={() => clearPicked(tab.id)}>Clear</button>
      <span className="spacer" />
      <button onClick={copySql} title="Copy the DELETE for the ticked rows"><Icon name="copy" />Copy SQL</button>
      <button className="danger-btn" onClick={() => askDeleteRows(tab)} data-testid="delete-picked">
        <Icon name="trash" />Delete {n} row{n === 1 ? '' : 's'}
      </button>
    </div>
  );
}
