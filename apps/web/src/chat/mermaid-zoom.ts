export const minZoom = 0.5;
export const maxZoom = 3;
const zoomStep = 0.25;

const clampZoom = (zoom: number) => Math.min(maxZoom, Math.max(minZoom, zoom));

/** The next button step: snaps to the 25% grid, then moves one step. */
export function stepZoom(zoom: number, direction: 1 | -1) {
  const grid = zoom / zoomStep;
  const index =
    direction > 0 ? Math.floor(grid + 1e-6) + 1 : Math.ceil(grid - 1e-6) - 1;
  return clampZoom(index * zoomStep);
}

/** Ctrl/Cmd + wheel (and trackpad pinch) zoom factor for one wheel event. */
export function wheelZoom(zoom: number, event: WheelEvent) {
  const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
  return clampZoom(zoom * Math.exp(-event.deltaY * lines * 0.002));
}

/**
 * How far to scroll so the point that sat under the pointer, at fraction
 * (fx, fy) of the old SVG box, is back under the pointer in the resized box.
 */
export function anchorShift(
  point: { x: number; y: number; fx: number; fy: number },
  box: { left: number; top: number; width: number; height: number },
) {
  return {
    x: box.left + point.fx * box.width - point.x,
    y: box.top + point.fy * box.height - point.y,
  };
}
