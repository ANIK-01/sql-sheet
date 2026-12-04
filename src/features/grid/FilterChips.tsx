import type { Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { chipText, clearColumnFilters, openFilterBox, setColumnFilter } from './filters';

/** The active column filters above the grid: click one to change it, × to remove it. */
export function FilterChips({ tab }: { tab: Tab }) {
  const filters = tab.view.columnFilters;
  if (!filters.length) return null;
  return (
    <div className="chips" data-testid="filter-chips">
      <span className="muted small">Filters</span>
      {filters.map((f) => (
        <span key={f.column} className="fchip">
          <button className="fchip-text" title="Change this filter" onClick={(e) => openFilterBox(tab.id, f.column, e.currentTarget)}>
            {chipText(f)}
          </button>
          <button className="fchip-x" title="Remove this filter" aria-label={`Remove filter on ${f.column}`} onClick={() => setColumnFilter(tab.id, f.column, null)}>
            <Icon name="x" size={12} />
          </button>
        </span>
      ))}
      {filters.length > 1 && <button className="link small" onClick={() => clearColumnFilters(tab.id)}>Clear all</button>}
    </div>
  );
}
