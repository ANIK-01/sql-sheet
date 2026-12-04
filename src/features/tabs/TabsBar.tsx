import { useApp } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { activate, closeTab } from './actions';

export function TabsBar() {
  const tabs = useApp((s) => s.tabs);
  const active = useApp((s) => s.activeTab);
  const sources = useApp((s) => s.sources);
  return (
    <nav className="tabs">
      {tabs.map((t) => {
        const src = sources[t.sourceId];
        const label = t.kind === 'table' && src && !src.info.flat && t.db ? `${t.db}.${t.title}` : t.title;
        return (
          <div
            key={t.id}
            className={`tab${t.id === active ? ' on' : ''}`}
            title={src ? `${src.info.label} › ${label}` : label}
            onClick={() => activate(t.id)}
            onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
          >
            <Icon name={t.kind === 'query' ? 'code' : t.kind === 'db' ? 'db' : 'table'} />
            <span className="t">{label}</span>
            <button className="close" title="Close tab" onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}><Icon name="x" /></button>
          </div>
        );
      })}
    </nav>
  );
}
