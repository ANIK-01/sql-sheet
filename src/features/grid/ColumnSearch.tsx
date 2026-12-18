import { useEffect, useState } from 'react';
import type { Tab } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { useDebounced } from '../../shared/useDebounced';
import { setView } from '../tabs/actions';

/** Clears the box on Esc, when it has text; otherwise Esc does what it does elsewhere. */
export function clearOnEsc(e: React.KeyboardEvent<HTMLInputElement>, clear: () => void) {
  if (e.key === 'Escape' && e.currentTarget.value) {
    e.preventDefault();
    e.stopPropagation();
    clear();
  }
}

/**
 * The Find columns box. Shared by the Data and Structure tabs: both read and write
 * the tab's `view.columnSearch`, so text typed on one is there on the other.
 */
export function ColumnSearch({ tab, shown, total }: { tab: Tab; shown: number; total: number }) {
  const [text, setText] = useState(tab.view.columnSearch ?? '');
  const debounced = useDebounced(text, 120);
  const stored = tab.view.columnSearch ?? '';

  useEffect(() => setText(stored), [tab.id, stored]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (debounced !== stored) setView(tab.id, { columnSearch: debounced });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const searching = !!stored.trim();
  return (
    <label className="filter colsearch" title="Show only the columns whose name contains this text">
      <Icon name="columns" />
      <input id="column-search" type="search" placeholder="Find columns" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => clearOnEsc(e, () => setText(''))} data-testid="column-search" />
      {searching && total > 0 && (
        <span className={`colcount${shown ? '' : ' warn-text'}`} title={`${shown} of ${total} columns shown`} data-testid="column-count">
          {shown}/{total}
        </span>
      )}
    </label>
  );
}

/** Whether a name (or its name before a rename) contains the search text. */
export function nameMatches(search: string | undefined, ...names: (string | undefined)[]): boolean {
  const q = (search ?? '').trim().toLowerCase();
  return !q || names.some((n) => !!n && n.toLowerCase().includes(q));
}
