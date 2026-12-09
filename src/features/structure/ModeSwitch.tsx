import type { Tab } from '../../state/store';
import { setMode } from '../tabs/actions';

/** Data / Structure, at the start of a table tab's bar. */
export function ModeSwitch({ tab }: { tab: Tab }) {
  if (tab.kind !== 'table') return null;
  const mode = tab.mode ?? 'data';
  return (
    <span className="mode-switch" role="tablist">
      {(['data', 'structure'] as const).map((m) => (
        <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => mode !== m && setMode(tab.id, m)} data-testid={`mode-${m}`}>
          {m === 'data' ? 'Data' : 'Structure'}
        </button>
      ))}
    </span>
  );
}
