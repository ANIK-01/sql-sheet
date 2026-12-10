import { useRef } from 'react';
import { useApp } from '../state/store';
import { Splitter } from '../features/query/Splitter';
import { defaultShare, toggleFold } from '../features/query/split';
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
  const area = useRef<HTMLElement>(null);
  if (!tab) return null;
  if (tab.kind === 'table' && tab.mode === 'structure') {
    return (
      <section className="workspace">
        <StructureView key={`st-${tab.id}`} tab={tab} />
      </section>
    );
  }
  if (tab.kind === 'query') {
    // the editor takes its share of the height; either side can have all of it
    const share = tab.editorShare ?? defaultShare();
    const rows = state?.page?.rows.length;
    return (
      <section className="workspace" ref={area}>
        <div className={`q-top${tab.fold === 'editor' ? ' full' : tab.fold === 'results' ? ' folded' : ''}`} style={tab.fold ? undefined : { height: `${share * 100}%` }}>
          <QueryEditor key={tab.id} tab={tab} />
        </div>
        {!tab.fold && <Splitter tab={tab} area={() => area.current} />}
        {tab.fold === 'editor' ? (
          <button className="q-unfold" onClick={() => toggleFold(tab.id, 'editor')} data-testid="unfold-results">
            ▸ Results{rows != null ? ` (${rows.toLocaleString()} row${rows === 1 ? '' : 's'})` : ''}
          </button>
        ) : (
          <div className="q-bottom">
            <GridBar key={`bar-${tab.id}`} tab={tab} />
            <FilterChips tab={tab} />
            <SelectionBar tab={tab} />
            <DataGrid tab={tab} state={state} />
          </div>
        )}
      </section>
    );
  }
  return (
    <section className="workspace">
      {tab.kind === 'table' && <EditBar tab={tab} />}
      <GridBar key={`bar-${tab.id}`} tab={tab} />
      <FilterChips tab={tab} />
      <SelectionBar tab={tab} />
      <DataGrid tab={tab} state={state} />
    </section>
  );
}
