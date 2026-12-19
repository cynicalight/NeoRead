/**
 * Distinguishes files dragged in from the operating system from drags that
 * start inside NeoRead. On Windows, Chromium exposes a dragged page image as a
 * "Files" drag, so dropping it back into the app would otherwise reach the
 * import and attachment handlers (#124).
 */
const internalDragType = "application/x-neoread-internal-drag";

const draggableImage = (target: EventTarget | null) =>
  target instanceof Element &&
  target.localName === "img" &&
  target.getAttribute("draggable") !== "true";

/** Installed once at startup; returns an uninstaller for tests and HMR. */
export function installInternalDragGuard(target: Window = window) {
  const start = (event: DragEvent) => {
    // Reading surfaces show book and translation images; none of them are
    // drag sources, and a native image drag is what reached the import path.
    if (draggableImage(event.target)) event.preventDefault();
  };
  // Runs after the app's own handlers. The marker travels with this drag's
  // data, so nothing is left behind when a drag is cancelled or its dragend
  // is lost, and a later drag from the system is never mistaken for it.
  const mark = (event: DragEvent) => {
    if (!event.defaultPrevented)
      event.dataTransfer?.setData(internalDragType, "");
  };
  target.addEventListener("dragstart", start, true);
  target.addEventListener("dragstart", mark);
  return () => {
    target.removeEventListener("dragstart", start, true);
    target.removeEventListener("dragstart", mark);
  };
}

/** True only for files dragged in from outside NeoRead. */
export function isExternalFileDrag(event: {
  dataTransfer: DataTransfer | null;
}) {
  const types = Array.from(event.dataTransfer?.types || []);
  return types.includes("Files") && !types.includes(internalDragType);
}
