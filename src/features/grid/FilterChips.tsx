import { useApp, type Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { fmt } from '../../shared/format';
import { setView } from '../tabs/actions';
import { askDeleteMatching } from '../change/actions';
import { canAddRow } from '../edit/actions';
import { shownColumns } from './columns';
import { chipText, clearColumnFilters, openFilterBox, setColumnFilter } from './filters';

/** The active column filters above the grid: click one to change it, × to remove it. */
export function FilterChips({ tab }: { tab: Tab }) {
  const filters = tab.view.columnFilters;
  const text = tab.view.filter.trim();
  const matching = useApp((s) => s.pages[tab.id]?.page?.total ?? null);
  const columns = useApp((s) => s.pages[tab.id]?.page?.columns);
  const search = (tab.view.columnSearch ?? '').trim();
  // the row filter searches only the shown columns, unless the column search matches none
  const narrowed = !!search && !!columns && shownColumns(columns, search).length > 0;
  if (!filters.length && !text) return null;
  const canDelete = tab.kind === 'table' && canAddRow(tab) && matching !== null && matching > 0;
  return (
    <div className="chips" data-testid="filter-chips">
      <span className="muted small">Filters</span>
      {text && (
        <span className="fchip">
          <span className="fchip-text">{narrowed ? `a column matching "${search}" contains ${text}` : `any column contains ${text}`}</span>
          <button className="fchip-x" title="Clear Filter rows" aria-label="Clear Filter rows" onClick={() => setView(tab.id, { filter: '' })}>
            <Icon name="x" size={12} />
          </button>
        </span>
      )}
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
      {filters.length + (text ? 1 : 0) > 1 && (
        <button className="link small" onClick={() => { clearColumnFilters(tab.id); setView(tab.id, { filter: '' }); }}>Clear all</button>
      )}
      {canDelete && (
        <>
          <span className="spacer" />
          <button className="link small danger-link" onClick={() => askDeleteMatching(tab, matching!)} data-testid="delete-matching">
            Delete {fmt(matching)} matching row{matching === 1 ? '' : 's'}…
          </button>
        </>
      )}
    </div>
  );
}
