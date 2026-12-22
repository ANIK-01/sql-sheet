/** MySQL's UNSIGNED, kept inside the column's type text (as MySQL reports it: `int(10) unsigned`). */

const NUMBER = /^\s*(tinyint|smallint|mediumint|int|integer|bigint|decimal|dec|numeric|fixed|float|double|real)\b/i;
const FLAG = /\s+unsigned\b/gi;

/** Whether MySQL allows UNSIGNED on this type: the number types. */
export const allowsUnsigned = (type: string) => NUMBER.test(type);

export const isUnsigned = (type: string) => /\bunsigned\b/i.test(type);

/** The type without the word unsigned. */
export const withoutUnsigned = (type: string) => type.replace(FLAG, '').replace(/^unsigned\s*/i, '');

/** The type with or without unsigned, placed right after the type and its size (before zerofill). */
export function setUnsigned(type: string, on: boolean): string {
  const base = withoutUnsigned(type);
  if (!on || !allowsUnsigned(base)) return base;
  const m = /^\s*[a-z]+(?:\s*\([^)]*\))?/i.exec(base);
  if (!m) return `${base} unsigned`;
  return `${m[0]} unsigned${base.slice(m[0].length)}`;
}
