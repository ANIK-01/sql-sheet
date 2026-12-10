import { useApp } from '../state/store';
import { DataGrid } from '../features/grid/DataGrid';
import { GridBar } from '../features/grid/GridBar';
import { FilterChips } from '../features/grid/FilterChips';
import { SelectionBar } from '../features/grid/SelectionBar';
import { EditBar } from '../features/grid/EditBar';
import { QueryEditor } from '../features/query/QueryEditor';
import { StructureView } from '../features/structure/StructureView';

export function Workspace() {
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  const state = useApp((s) => (tab ? s.pages[tab.id] : undefined));
  if (!tab) return null;
  if (tab.kind === 'table' && tab.mode === 'structure') {
    return (
      <section className="workspace">
        <StructureView key={`st-${tab.id}`} tab={tab} />
      </section>
    );
  }
  return (
    <section className="workspace">
      {tab.kind === 'query' && <QueryEditor key={tab.id} tab={tab} />}
      {tab.kind === 'table' && <EditBar tab={tab} />}
      <GridBar key={`bar-${tab.id}`} tab={tab} />
      <FilterChips tab={tab} />
      <SelectionBar tab={tab} />
      <DataGrid tab={tab} state={state} />
    </section>
  );
}
