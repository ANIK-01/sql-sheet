import type { Cell } from '../api';

export const fmt = (n: number | null | undefined) => (n === null || n === undefined ? '' : n.toLocaleString());

export const size = (b: number) =>
  b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;

export const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export const cellText = (v: Cell) => (v === null ? '' : typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v));

/** Letters, digits, spaces and . _ - only: safe file names everywhere. */
export const safeName = (s: string) =>
  s.replace(/[^\p{L}\p{N} ._-]+/gu, '_').replace(/^[_ .]+|[_ .]+$/g, '').slice(0, 80) || 'export';

let seq = 0;
export const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(++seq).toString(36)}`;
