import { useApp } from '../state/store';

/** Colours a saved connection can carry, so its tabs and sidebar entry show where you are. */
export const CONN_COLORS = [
  { id: '', hex: '', hint: 'No colour' },
  { id: 'red', hex: '#e5484d', hint: 'Red: production, take care' },
  { id: 'amber', hex: '#f2a30f', hint: 'Amber: staging' },
  { id: 'green', hex: '#30a46c', hint: 'Green: local or development' },
  { id: 'blue', hex: '#3e7bfa', hint: 'Blue' },
  { id: 'violet', hex: '#8e4ec6', hint: 'Violet' },
  { id: 'gray', hex: '#8b8d98', hint: 'Grey' },
] as const;

export const colorHex = (id: string | undefined) => CONN_COLORS.find((c) => c.id && c.id === id)?.hex ?? '';

/** The colour of the saved connection behind an open source ('' for none or a file). */
export function useSourceColor(sourceId: string | undefined): string {
  return useApp((s) => {
    const saved = sourceId ? s.sources[sourceId]?.info.savedId : null;
    return saved ? colorHex(s.saved.find((c) => c.id === saved)?.color) : '';
  });
}

/** The colour of a saved connection by its id. */
export function savedColor(saved: { color?: string } | undefined): string {
  return colorHex(saved?.color);
}

/** CSS variable for a connection colour, for style={...}. */
export const connVar = (hex: string) => (hex ? ({ '--conn': hex } as React.CSSProperties) : undefined);
