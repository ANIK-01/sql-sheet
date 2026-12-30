import { activeTab, get, set, toast, useApp, type MenuItem } from '../state/store';
import { Icon } from '../shared/Icon';
import { openMenu } from '../shared/Menu';
import { copyPage, exportDatabase, exportView } from '../features/export/actions';
import { pickFiles } from '../features/files/actions';
import { openQueryTab } from '../features/tabs/actions';
import { isMac, useWindowTitle, WindowControls } from './WindowControls';

const newQuery = () => openQueryTab() || toast('Connect to a server or open a file first.', true);

/** The top bar: New and Open on the left, Go to table in the middle, Export on the right. */
export function Toolbar() {
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  const conn = useApp((s) => (tab ? s.sources[tab.sourceId]?.info.label : undefined));
  useWindowTitle(tab ? `${tab.title}${conn && conn !== tab.title ? ` — ${conn}` : ''} — SQL Sheet` : 'SQL Sheet');

  const newMenu = (e: React.MouseEvent) => {
    const t = activeTab();
    const s = t ? get().sources[t.sourceId] : undefined;
    const where = t?.db ?? (s?.info.flat ? s.dbOrder[0] : undefined);
    const items: MenuItem[] = [
      { label: 'Connection…', icon: 'plug', keys: 'Ctrl+N', onClick: () => set({ connDialog: {} }) },
      { label: 'Query tab', icon: 'code', keys: 'Ctrl+T', onClick: newQuery },
    ];
    if (t && s && where) items.push({ label: `Table in ${where}…`, icon: 'tablePlus', divider: true, onClick: () => set({ newTable: { sourceId: t.sourceId, db: where } }) });
    if (t && s?.info.kind === 'server') items.push({ label: `Database on ${s.info.label}…`, icon: 'dbPlus', divider: !where, onClick: () => set({ newDb: t.sourceId }) });
    openMenu(e, items);
  };

  const exportMenu = (e: React.MouseEvent) => {
    const t = activeTab();
    if (!t) return toast('Open a table or a query result first.', true);
    const s = get().sources[t.sourceId];
    const where = t.db ?? (s?.info.flat ? s.dbOrder[0] : undefined);
    const what = t.kind === 'query' ? 'This result' : t.kind === 'db' ? 'This list' : `This table (${t.title.split('.').pop()})`;
    const items: MenuItem[] = [
      { heading: what, label: 'Copy rows', icon: 'copy', onClick: copyPage },
      { label: 'CSV file…', icon: 'csv', onClick: () => exportView('csv') },
      { label: 'Excel file (XLSX)…', icon: 'xlsx', onClick: () => exportView('xlsx') },
      { label: 'SQL file (INSERTs)…', icon: 'sql', onClick: () => exportView('sql') },
    ];
    if (where) {
      items.push(
        { divider: true, heading: `Whole database (${s?.info.flat ? s.info.label : where})`, label: 'All tables → one XLSX…', icon: 'files', onClick: () => exportDatabase('xlsx') },
        { label: 'All tables → CSV files…', icon: 'files', onClick: () => exportDatabase('csv') },
        { label: 'SQL dump…', icon: 'sql', onClick: () => set({ sqlDump: { sourceId: t.sourceId, db: where } }) },
      );
    }
    openMenu(e, items);
  };

  return (
    // the bar is also the window's title bar: drag its empty parts to move the window, double-click to maximise
    <header className={`toolbar${isMac ? ' mac' : ''}`} data-tauri-drag-region>
      <span className="brand" title="SQL Sheet" data-tauri-drag-region>
        <span className="brand-mark"><img src="/logo.svg" alt="" width={22} height={22} draggable={false} /></span>
        <span className="tb-label">SQL Sheet</span>
      </span>
      <button className="primary tb-new" onClick={newMenu} title="New connection, query, table or database" data-testid="new-menu">
        <Icon name="plus" /><span className="tb-label">New</span><Icon name="chevDown" size={13} />
      </button>
      <button className="ghost" onClick={pickFiles} title="Open .db, .sqlite, .sql, .csv or .xlsx (Ctrl+O)" data-testid="open-file">
        <Icon name="folder" /><span className="tb-label">Open</span>
      </button>
      <span className="tb-sep" />
      <button className="goto" onClick={() => set({ quickOpen: true })} title="Go to a table or database (Ctrl+P)" data-testid="goto">
        <Icon name="search" size={14} /><span className="goto-text">Go to table…</span><kbd>Ctrl P</kbd>
      </button>
      <span className="spacer" data-tauri-drag-region />
      <button onClick={exportMenu} disabled={!tab} title={tab ? 'Copy or export this table, this result or the whole database' : 'Open a table first'} data-testid="export-menu">
        <Icon name="download" /><span className="tb-label">Export</span><Icon name="chevDown" size={13} />
      </button>
      <WindowControls />
    </header>
  );
}
