import type { ReactNode } from 'react';
import type React from 'react';
import { Icon } from '../../shared/Icon';

interface Props {
  depth?: 0 | 1 | 2;
  /** true = open, false = closed, undefined = no arrow */
  open?: boolean;
  onToggle?: () => void;
  dot?: boolean;
  /** Connection colour: a small bar before the icon. */
  color?: string;
  icon: string;
  label: string;
  /** Text to highlight inside the label (search match). */
  match?: string;
  count?: string;
  /** A star to add or remove a favourite: shown on hover, always when it is one. */
  star?: { on: boolean; onToggle: () => void };
  /** Extra class, such as 'srv' for a server row. */
  className?: string;
  style?: React.CSSProperties;
  selected?: boolean;
  title?: string;
  onClick: () => void;
  actions?: ReactNode;
  /** Right-click: opens the row's menu. */
  onMenu?: (e: React.MouseEvent) => void;
  testId?: string;
}

/** One row of the sidebar tree. Clicking the arrow only expands; clicking the row opens. */
export function TreeNode({ depth = 0, open, onToggle, dot, color, icon, label, match, count, selected, title, onClick, actions, onMenu, testId, star, className, style }: Props) {
  return (
    <div
      className={`node${depth ? ` d${depth}` : ''}${selected ? ' sel' : ''}${className ? ` ${className}` : ''}`}
      style={style}
      role="treeitem"
      tabIndex={0}
      title={title ?? label}
      data-testid={testId}
      onClick={onClick}
      onContextMenu={onMenu}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
    >
      {open === undefined ? (
        <span className="chev-slot" />
      ) : (
        <span
          onClick={(e) => {
            e.stopPropagation();
            (onToggle ?? onClick)();
          }}
          style={{ display: 'flex' }}
        >
          <svg className={`ic chev${open ? ' open' : ''}`} viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" /></svg>
        </span>
      )}
      {dot !== undefined && <span className={`dot${dot ? ' on' : ''}`} />}
      {color && <span className="conn-mark" style={{ background: color }} />}
      <Icon name={icon} />
      <span className="lbl"><Highlight text={label} match={match} /></span>
      {count ? <span className="cnt">{count}</span> : null}
      {star && (
        <button
          className={`star${star.on ? ' on' : ''}`}
          title={star.on ? 'Remove from favourites' : 'Add to favourites'}
          aria-pressed={star.on}
          onClick={(e) => {
            e.stopPropagation();
            star.onToggle();
          }}
          data-testid={testId ? `star-${testId}` : undefined}
        >
          {star.on ? '★' : '☆'}
        </button>
      )}
      {actions}
    </div>
  );
}

/** The label with the first occurrence of `match` marked. */
export function Highlight({ text, match }: { text: string; match?: string }) {
  const i = match ? text.toLowerCase().indexOf(match.toLowerCase()) : -1;
  if (!match || i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + match.length)}</mark>
      {text.slice(i + match.length)}
    </>
  );
}

/** A small icon button on a row, shown while the row is under the mouse. */
export function RowButton({ icon, title, onClick, testId }: { icon: string; title: string; onClick: (e: React.MouseEvent) => void; testId?: string }) {
  return (
    <button
      className={`rowbtn${icon === 'dots' ? ' more' : ''}`}
      title={title}
      aria-label={title}
      data-testid={testId}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
    >
      <Icon name={icon} size={icon === 'dots' ? 16 : 15} />
    </button>
  );
}
