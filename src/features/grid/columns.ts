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
    let chars = 0;
    for (const r of p.rows.slice(0, 100)) chars = Math.max(chars, Math.min(48, cellText(r[i]).length));
    // the header also holds the filter and sort buttons (about 50px)
    const header = Math.max(c.length * 7.8, (p.types[i] ?? '').length * 6.2) + 62;
    return Math.round(Math.min(380, Math.max(64, chars * 7.4 + 22, Math.min(300, header))));
  });
}

/** The width that shows the longest value on the page and the header in full. */
export function fitWidth(p: Page, i: number): number {
  let chars = 0;
  for (const r of p.rows) chars = Math.max(chars, Math.min(120, cellText(r[i]).length));
  const header = Math.max(p.columns[i].length * 7.8, (p.types[i] ?? '').length * 6.2) + 62;
  return Math.round(Math.min(900, Math.max(64, chars * 7.4 + 22, header)));
}

/** Indexes of the columns whose name contains `search` (all of them when it is empty). */
export function shownColumns(columns: string[], search: string | undefined): number[] {
  const q = (search ?? '').trim().toLowerCase();
  return columns.map((_, i) => i).filter((i) => !q || columns[i].toLowerCase().includes(q));
}
