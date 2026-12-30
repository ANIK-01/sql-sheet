import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { fail, set, useApp } from '../state/store';
import { loadFavs } from '../features/explorer/favourites';
import { Toasts } from '../shared/Toasts';
import { ConnectionDialog } from '../features/connections/ConnectionDialog';
import { Sidebar } from '../features/explorer/Sidebar';
import { refreshSaved } from '../features/explorer/actions';
import { ImportProgress } from '../features/files/ImportProgress';
import { openPaths } from '../features/files/actions';
import { CellDialog } from '../features/grid/CellDialog';
import { ColumnFilterBox } from '../features/grid/ColumnFilterBox';
import { AddRowDialog } from '../features/edit/AddRowDialog';
import { Menu } from '../shared/Menu';
import { ConfirmChange } from '../features/change/ConfirmChange';
import { NewDatabaseDialog } from '../features/change/NewDatabaseDialog';
import { CreateTableDialog } from '../features/change/CreateTableDialog';
import { ImportSqlDialog } from '../features/change/ImportSqlDialog';
import { SqlDumpDialog } from '../features/export/SqlDumpDialog';
import { CloseAskDialog } from '../features/tabs/CloseAskDialog';
import { EditAskDialog } from '../features/grid/EditAskDialog';
import { QuickOpen } from '../features/quickopen/QuickOpen';
import { KeysHelp } from './KeysHelp';
import { loadSettings } from '../features/settings/theme';
import { TabsBar } from '../features/tabs/TabsBar';
import { UpdateBar } from '../features/updates/UpdateBar';
import { scheduleUpdateCheck } from '../features/updates/actions';
import { StatusBar } from './StatusBar';
import { Toolbar } from './Toolbar';
import { Welcome } from './Welcome';
import { Workspace } from './Workspace';
import { useShortcuts } from './useShortcuts';

export function App() {
  const hasTabs = useApp((s) => s.tabs.length > 0);
  const dialog = useApp((s) => s.connDialog);
  const colFilter = useApp((s) => s.colFilter);
  const addRow = useApp((s) => s.addRow);
  const confirmChange = useApp((s) => s.confirm);
  const newDb = useApp((s) => s.newDb);
  const newTable = useApp((s) => s.newTable);
  const sqlImport = useApp((s) => s.sqlImport);
  const sqlDump = useApp((s) => s.sqlDump);
  const [sidebar, setSidebar] = useState(260);
  useShortcuts();

  useEffect(() => {
    loadSettings().catch(fail);
    set({ favs: loadFavs() });
    api.drivers().then((drivers) => set({ drivers })).catch(fail);
    refreshSaved().catch(fail);
    // drop files anywhere to open them
    const off = getCurrentWebview().onDragDropEvent((e) => {
      const t = e.payload.type;
      document.body.classList.toggle('dragging', t === 'enter' || t === 'over');
      if (t === 'drop') openPaths(e.payload.paths);
    });
    const stopCheck = scheduleUpdateCheck();
    return () => {
      off.then((f) => f());
      stopCheck();
    };
  }, []);

  const startResize = (e: React.MouseEvent) => {
    const x0 = e.clientX;
    const w0 = sidebar;
    const move = (m: MouseEvent) => setSidebar(Math.min(520, Math.max(180, w0 + m.clientX - x0)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    e.preventDefault();
  };

  return (
    <>
      <Toolbar />
      <UpdateBar />
      <div className="body">
        <Sidebar width={sidebar} />
        <div className="resizer" onMouseDown={startResize} />
        <main className="main">
          <TabsBar />
          {hasTabs ? <Workspace /> : <Welcome />}
          <StatusBar />
        </main>
      </div>
      {dialog && <ConnectionDialog key={dialog.editing?.id ?? dialog.driver ?? 'new'} />}
      <CellDialog />
      <CloseAskDialog />
      <EditAskDialog />
      <QuickOpen />
      <KeysHelp />
      {colFilter && <ColumnFilterBox key={`${colFilter.tabId}|${colFilter.column}|${colFilter.x}`} />}
      {addRow && <AddRowDialog key={addRow} />}
      {confirmChange && <ConfirmChange key={JSON.stringify(confirmChange.change).slice(0, 200)} />}
      {newDb && <NewDatabaseDialog key={newDb} />}
      {newTable && <CreateTableDialog key={`${newTable.sourceId}|${newTable.db}`} />}
      {sqlImport && <ImportSqlDialog key={sqlImport.path + sqlImport.db} />}
      {sqlDump && <SqlDumpDialog key={sqlDump.sourceId + sqlDump.db + (sqlDump.only?.name ?? '')} />}
      <Menu />
      <ImportProgress />
      <Toasts />
    </>
  );
}
