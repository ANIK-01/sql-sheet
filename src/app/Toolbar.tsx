import { set } from '../state/store';
import { Icon } from '../shared/Icon';
import { copyPage, exportDatabase, exportView } from '../features/export/actions';
import { pickFiles } from '../features/files/actions';
import { openQueryTab } from '../features/tabs/actions';
import { toast } from '../state/store';

export function Toolbar() {
  return (
    <header className="toolbar">
      <button onClick={() => set({ connDialog: {} })} title="New connection (Ctrl+N)"><Icon name="plug" />New connection</button>
      <button onClick={pickFiles} title="Open .db, .sqlite, .sql, .csv or .xlsx (Ctrl+O)"><Icon name="folder" />Open file</button>
      <button onClick={() => openQueryTab() || toast('Connect to a server or open a file first.', true)} title="New query tab (Ctrl+T)"><Icon name="code" />New query</button>
      <span className="spacer" />
      <button onClick={copyPage} title="Copy this page, ready to paste into Excel or Google Sheets"><Icon name="copy" />Copy</button>
      <button onClick={() => exportView('csv')} title="Export the current table or result as CSV"><Icon name="csv" />CSV</button>
      <button onClick={() => exportView('xlsx')} title="Export the current table or result as XLSX"><Icon name="xlsx" />XLSX</button>
      <button onClick={() => exportView('sql')} title="Export the current table or result as SQL INSERT statements (same filters and sort)" data-testid="export-sql"><Icon name="sql" />SQL</button>
      <button onClick={() => exportDatabase('xlsx')} title="Every table of this database in one workbook, one sheet per table"><Icon name="files" />All tables → XLSX</button>
      <button onClick={() => exportDatabase('csv')} title="Every table of this database as CSV files in a folder"><Icon name="files" />All → CSV</button>
    </header>
  );
}
