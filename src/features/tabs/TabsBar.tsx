import { get, useApp, type MenuItem } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { openMenu } from '../../shared/Menu';
import { activate, closeTab, closeTabs, duplicateTab } from './actions';
import { changesOf } from '../structure/draft';
import { connVar, savedColor } from '../../shared/connColor';
import { countEdits } from '../grid/edits';

/** Right-click on a tab: close it, the others, those on one side, or all; or duplicate it. */
function tabMenu(id: string): MenuItem[] {
  const ids = get().tabs.map((t) => t.id);
  const i = ids.indexOf(id);
  const kind = get().tabs[i]?.kind;
  const items: MenuItem[] = [{ label: 'Close', icon: 'x', onClick: () => closeTab(id) }];
  if (ids.length > 1) items.push({ label: 'Close others', icon: 'closeOthers', onClick: () => closeTabs(ids.filter((x) => x !== id)) });
  if (i < ids.length - 1) items.push({ label: 'Close tabs to the right', icon: 'closeRight', onClick: () => closeTabs(ids.slice(i + 1)) });
  if (i > 0) items.push({ label: 'Close tabs to the left', icon: 'closeLeft', onClick: () => closeTabs(ids.slice(0, i)) });
  items.push({ label: 'Close all', icon: 'closeAll', divider: true, onClick: () => closeTabs(ids) });
  if (kind !== 'db') items.push({ label: 'Duplicate tab', icon: 'copy', divider: true, onClick: () => duplicateTab(id) });
  return items;
}

export function TabsBar() {
  const tabs = useApp((s) => s.tabs);
  const active = useApp((s) => s.activeTab);
  const sources = useApp((s) => s.sources);
  const drafts = useApp((s) => s.structureDrafts);
  const edits = useApp((s) => s.gridEdits);
  const saved = useApp((s) => s.saved);
  const colorOf = (sourceId: string) => {
    const id = sources[sourceId]?.info.savedId;
    return id ? savedColor(saved.find((c) => c.id === id)) : '';
  };
  const dirty = (id: string) => changesOf(drafts[id]).count > 0 || countEdits(edits[id]).cells > 0;
  return (
    <div className="tabs-row">
      <nav className="tabs">
        {tabs.map((t) => {
          const src = sources[t.sourceId];
          const label = t.kind === 'table' && src && !src.info.flat && t.db ? `${t.db}.${t.title}` : t.title;
          return (
            <div
              key={t.id}
              className={`tab${t.id === active ? ' on' : ''}${colorOf(t.sourceId) ? ' has-conn' : ''}`}
              style={connVar(colorOf(t.sourceId))}
              title={src ? `${src.info.label} › ${label}` : label}
              onClick={() => activate(t.id)}
              onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
              onContextMenu={(e) => openMenu(e, tabMenu(t.id))}
              data-testid={`tab-${t.title}`}
            >
              <Icon name={t.kind === 'query' ? 'code' : t.kind === 'db' ? 'db' : 'table'} />
              <span className="t">{label}</span>
              <button className={`close${dirty(t.id) ? ' dirty' : ''}`} title={dirty(t.id) ? 'Unsaved changes. Close tab' : 'Close tab'} onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}>
                {dirty(t.id) ? <span className="dot" /> : <Icon name="x" />}
              </button>
            </div>
          );
        })}
      </nav>
      {tabs.length > 1 && (
        <button className="close-all" title="Close all tabs (Ctrl+Shift+W)" onClick={() => closeTabs(tabs.map((t) => t.id))} data-testid="close-all-tabs">
          <Icon name="closeAll" />
        </button>
      )}
    </div>
  );
}
