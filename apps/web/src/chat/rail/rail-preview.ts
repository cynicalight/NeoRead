// Adapted from Orca (MIT), see public/orca-rail-LICENSE.txt.
export const NEIGHBORS = 3;
export const ROW = 6;
export const MAX_HALF_FOCUS = 12.5;
export const INSET = 2;
export const SEARCH_HEIGHT = 10;
export const SEARCH_NEIGHBORS = 12;
export const SEARCH_ROW = 7;

export function searchRows(count: number): number {
  return Math.min(Math.max(0, count - 1), SEARCH_NEIGHBORS);
}

export function searchTop(total: number): string {
  const height =
    SEARCH_HEIGHT +
    2 * (INSET + MAX_HALF_FOCUS) +
    searchRows(total) * SEARCH_ROW;
  return `max(0px, calc(50% - var(--spacing) * ${height / 2}))`;
}

export function railSearchCenter(total: number, count: number): string {
  const center =
    SEARCH_HEIGHT +
    INSET +
    MAX_HALF_FOCUS +
    (searchRows(count) * SEARCH_ROW) / 2;
  return `min(50%, calc(${searchTop(total)} + var(--spacing) * ${center}))`;
}
