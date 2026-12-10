const KEY = 'sqlsheet.structureSide';
export const SIDE_DEFAULT = 260;
export const SIDE_MIN = 180;

/** The width of the indexes and foreign keys panel: the last one used. */
export function savedSideWidth(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v >= SIDE_MIN && v < 4000 ? v : SIDE_DEFAULT;
  } catch {
    return SIDE_DEFAULT;
  }
}

export function saveSideWidth(w: number) {
  try {
    localStorage.setItem(KEY, String(Math.round(w)));
  } catch {
    /* storage may be unavailable */
  }
}

/** Keeps the panel between its minimum and 60% of the body. */
export function clampSide(w: number, bodyWidth: number): number {
  const max = Math.max(SIDE_MIN, bodyWidth * 0.6);
  return Math.round(Math.min(max, Math.max(SIDE_MIN, w)));
}
