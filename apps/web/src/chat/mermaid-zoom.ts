export const minZoom = 0.5;
export const maxZoom = 3;
const zoomStep = 0.25;

const clampZoom = (zoom: number) =>
  Math.min(maxZoom, Math.max(minZoom, zoom));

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
