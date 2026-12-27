import type { PointerEvent as ReactPointerEvent } from "react";

export const MIN_COMPOSER_HEIGHT = 36;
export const DEFAULT_MAX_COMPOSER_HEIGHT = 520;
export const COMPOSER_RESIZE_STEP = 24;

export function maxComposerHeight(viewportHeight?: number): number {
  const height =
    typeof viewportHeight === "number" &&
    Number.isFinite(viewportHeight) &&
    viewportHeight > 0
      ? viewportHeight
      : 900;
  return Math.max(
    220,
    Math.min(DEFAULT_MAX_COMPOSER_HEIGHT, Math.round(height * 0.5)),
  );
}

export function clampComposerHeight(
  height: number,
  viewportHeight?: number,
): number {
  if (!Number.isFinite(height)) return MIN_COMPOSER_HEIGHT;
  return Math.round(
    Math.max(
      MIN_COMPOSER_HEIGHT,
      Math.min(maxComposerHeight(viewportHeight), height),
    ),
  );
}

function getStorage(): Storage | undefined {
  try {
    if (
      typeof localStorage !== "undefined" &&
      typeof localStorage.getItem === "function" &&
      typeof localStorage.setItem === "function" &&
      typeof localStorage.removeItem === "function"
    ) {
      return localStorage;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function readComposerHeight(
  key: string,
  viewportHeight?: number,
): number | undefined {
  const storage = getStorage();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(key);
    if (!raw) return undefined;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
    return clampComposerHeight(parsed, viewportHeight);
  } catch {
    return undefined;
  }
}

export function writeComposerHeight(
  key: string,
  height: number | undefined,
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (height === undefined || !Number.isFinite(height)) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, String(Math.round(height)));
    }
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

/**
 * Follows a vertical drag from a resize handle until release. The page keeps
 * the vertical resize cursor and suppresses text selection while dragging.
 */
export function dragVertically(
  event: ReactPointerEvent<HTMLElement>,
  move: (dy: number) => void,
  end: () => void,
) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget;
  const startY = event.clientY;
  handle.setPointerCapture?.(event.pointerId);
  document.body.dataset.resizingVertical = "";
  const onMove = (e: PointerEvent) => move(e.clientY - startY);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    handle.removeEventListener("lostpointercapture", finish);
    delete document.body.dataset.resizingVertical;
    if (handle.hasPointerCapture?.(event.pointerId)) {
      handle.releasePointerCapture(event.pointerId);
    }
    end();
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
  handle.addEventListener("lostpointercapture", finish);
  return finish;
}
