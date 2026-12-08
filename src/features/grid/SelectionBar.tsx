import { api } from '../../api';
import { get, toast, useApp, type Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { openMenu } from '../../shared/Menu';
import { askDeleteRows } from '../change/actions';
import { canAddRow } from '../edit/actions';
import { exportPicked } from '../export/actions';
import { clearPicked } from './selection';

/** Shown while rows are ticked: how many, Clear, Export, and for tables Copy SQL and Delete. */
export function SelectionBar({ tab }: { tab: Tab }) {
  const n = useApp((s) => s.selection[tab.id]?.length ?? 0);
  if (!n) return null;
  const canDelete = canAddRow(tab);
  const exportMenu = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: 'CSV', icon: 'csv', onClick: () => exportPicked(tab, 'csv') },
      { label: 'XLSX', icon: 'xlsx', onClick: () => exportPicked(tab, 'xlsx') },
      { label: 'SQL INSERTs', icon: 'sql', onClick: () => exportPicked(tab, 'sql') },
    ]);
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
      <button onClick={exportMenu} title="Save the ticked rows as CSV, XLSX or SQL" data-testid="export-picked"><Icon name="download" />Export ▾</button>
      {canDelete && (
        <>
          <button onClick={copySql} title="Copy the DELETE for the ticked rows"><Icon name="copy" />Copy SQL</button>
          <button className="danger-btn" onClick={() => askDeleteRows(tab)} data-testid="delete-picked">
            <Icon name="trash" />Delete {n} row{n === 1 ? '' : 's'}
          </button>
        </>
      )}
    </div>
  );
}
