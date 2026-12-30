import { useEffect, useRef, useState } from 'react';
import type { Settings } from '../../api';
import { useApp } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { saveSettings } from './theme';

const ACCENTS: { id: Settings['accent']; label: string; hex: string }[] = [
  { id: 'blue', label: 'Blue', hex: '#1f6feb' },
  { id: 'teal', label: 'Teal', hex: '#0d9488' },
  { id: 'violet', label: 'Violet', hex: '#7c3aed' },
  { id: 'amber', label: 'Amber', hex: '#d97706' },
  { id: 'rose', label: 'Rose', hex: '#e11d48' },
];

/** Theme, accent colour, zebra rows and row height, in a small panel from the status bar. */
export function ThemePicker() {
  const s = useApp((st) => st.settings);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="appearance" ref={box}>
      <button className="st-btn" title="Appearance: theme, accent colour, rows" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="appearance">
        <Icon name="palette" size={14} />
        <span>{s.theme === 'system' ? 'System' : s.theme === 'dark' ? 'Dark' : 'Light'}</span>
      </button>
      {open && (
        <div className="appearance-pop" data-testid="appearance-pop">
          <div className="ap-row">
            <span>Theme</span>
            <div className="seg">
              {(['system', 'light', 'dark'] as const).map((t) => (
                <button key={t} className={s.theme === t ? 'on' : ''} onClick={() => saveSettings({ theme: t })} data-testid={`theme-${t}`}>
                  {t[0].toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="ap-row">
            <span>Accent</span>
            <div className="ap-swatches">
              {ACCENTS.map((a) => (
                <button
                  key={a.id}
                  className={`conn-swatch${s.accent === a.id ? ' on' : ''}`}
                  style={{ '--sw': a.hex } as React.CSSProperties}
                  title={a.label}
                  aria-label={a.label}
                  onClick={() => saveSettings({ accent: a.id })}
                  data-testid={`accent-${a.id}`}
                />
              ))}
            </div>
          </div>
          <label className="ap-check"><input type="checkbox" checked={s.zebra} onChange={(e) => saveSettings({ zebra: e.target.checked })} data-testid="zebra" />Zebra rows</label>
          <label className="ap-check"><input type="checkbox" checked={s.compact} onChange={(e) => saveSettings({ compact: e.target.checked })} data-testid="compact" />Compact rows</label>
        </div>
      )}
    </div>
  );
}
