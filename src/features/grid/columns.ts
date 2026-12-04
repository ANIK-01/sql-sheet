import type { Page } from '../../api';
import { cellText } from '../../shared/format';

const NUMERIC = /int|dec|num|real|float|double|money|serial|year/i;

/** Right-align numeric columns: by declared type, or when every sampled value is a number. */
export function numericColumns(p: Page): boolean[] {
  return p.columns.map((_, i) => {
    if (p.types[i] && NUMERIC.test(p.types[i])) return true;
    if (p.types[i]) return false;
    const sample = p.rows.slice(0, 50).map((r) => r[i]).filter((v) => v !== null);
    return sample.length > 0 && sample.every((v) => typeof v === 'number');
  });
}

/** Starting width of each column from its header, type and sampled values. */
export function autoWidths(p: Page): number[] {
  return p.columns.map((c, i) => {
    let chars = Math.max(c.length + 2, (p.types[i] ?? '').length);
    for (const r of p.rows.slice(0, 100)) chars = Math.max(chars, Math.min(48, cellText(r[i]).length));
    return Math.round(Math.min(380, Math.max(64, chars * 7.4 + 22)));
  });
}
