import { useApp } from '../state/store';
import { DataGrid } from '../features/grid/DataGrid';
import { GridBar } from '../features/grid/GridBar';
import { FilterChips } from '../features/grid/FilterChips';
import { SelectionBar } from '../features/grid/SelectionBar';
import { QueryEditor } from '../features/query/QueryEditor';

export function Workspace() {
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  const state = useApp((s) => (tab ? s.pages[tab.id] : undefined));
  if (!tab) return null;
  return (
    <section className="workspace">
      {tab.kind === 'query' && <QueryEditor key={tab.id} tab={tab} />}
      <GridBar key={`bar-${tab.id}`} tab={tab} />
      <FilterChips tab={tab} />
      <SelectionBar tab={tab} />
      <DataGrid tab={tab} state={state} />
    </section>
  );
}
