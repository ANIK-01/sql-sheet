import { useEffect, useRef } from 'react';
import { set, useApp } from '../state/store';
import { Icon } from './Icon';

/** The pop-up menu for ⋯ buttons and right-clicks. Esc, a click elsewhere or scrolling closes it. */
export function Menu() {
  const menu = useApp((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => set({ menu: null });
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', close);
    window.addEventListener('wheel', close, { passive: true });
    ref.current?.querySelector('button')?.focus();
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', close);
      window.removeEventListener('wheel', close);
    };
  }, [menu]);

  if (!menu) return null;
  // keep it fully inside the window, whichever side of the screen it opens on
  const x = Math.max(8, Math.min(menu.x, window.innerWidth - 268));
  const y = Math.max(8, Math.min(menu.y, window.innerHeight - (menu.items.length * 32 + menu.items.filter((i) => i.heading).length * 22 + 24)));
  return (
    <div className="menu" ref={ref} style={{ left: x, top: y }} role="menu" data-testid="menu">
      {menu.items.map((it) => (
        <div key={it.label}>
          {it.divider && <div className="menu-sep" />}
          {it.heading && <div className="menu-head">{it.heading}</div>}
          <button
            role="menuitem"
            className={it.danger ? 'danger' : undefined}
            onClick={() => {
              set({ menu: null });
              it.onClick();
            }}
          >
            {it.icon && <Icon name={it.icon} size={15} />}
            {it.label}
            {it.keys && <span className="menu-keys">{it.keys}</span>}
          </button>
        </div>
      ))}
    </div>
  );
}

/** Opens a menu under a button, or at the mouse for right-clicks. */
export function openMenu(e: React.MouseEvent, items: import('../state/store').MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const fromButton = e.type === 'click';
  // under the button: start at its left edge, so it never opens past the window's left side
  set({ menu: { x: fromButton ? r.left : e.clientX, y: fromButton ? r.bottom + 4 : e.clientY, items } });
}
