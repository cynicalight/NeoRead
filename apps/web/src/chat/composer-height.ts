import type { PointerEvent as ReactPointerEvent } from "react";

export const MIN_COMPOSER_HEIGHT = 36;
export const DEFAULT_MAX_COMPOSER_HEIGHT = 520;
export const COMPOSER_RESIZE_STEP = 24;

const QUICK_CHAT_MAX_HEIGHT = 240;
const QUICK_CHAT_FALLBACK_RESERVE = 250;
const MIN_QUICK_CHAT_MESSAGES = 140;
const MIN_QUICK_CHAT_HOME_OVERHEAD = 110;
const MIN_PANEL_MESSAGES = 160;
const DEFAULT_COMPOSER_CHROME = 76;

/**
 * Reads unscaled CSS layout height (`offsetHeight`/`clientHeight`) so active
 * transform animations such as Framer Motion `scale: 0.1 -> 1` never distort
 * height limits.
 */
function layoutHeight(el: HTMLElement | null): number {
  if (!el) return 0;
  return el.offsetHeight || el.clientHeight || 0;
}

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

/**
 * Computes the maximum textarea height allowed inside the composer's current
 * container so the message list and send/stop footer stay visible (especially
 * inside the compact library quick-chat panel).
 */
export function availableComposerMaxHeight(
  compose: HTMLElement | null,
  textarea: HTMLElement | null,
  viewportHeight?: number,
): number {
  const viewportCap = maxComposerHeight(viewportHeight);
  if (!compose) return viewportCap;
  const quickChat = compose.closest<HTMLElement>(".workbench-quick-chat");
  const panel =
    quickChat ??
    compose.closest<HTMLElement>(".workbench-island, .ai-panel, .chat-panel");
  if (!panel) return viewportCap;

  const panelHeight = layoutHeight(panel);
  const composeHeight = layoutHeight(compose);
  const textareaHeight = layoutHeight(textarea);
  const composerChrome =
    composeHeight > 0 && textareaHeight > 0 && composeHeight >= textareaHeight
      ? composeHeight - textareaHeight + 16
      : DEFAULT_COMPOSER_CHROME;

  if (quickChat) {
    const viewport =
      typeof viewportHeight === "number" &&
      Number.isFinite(viewportHeight) &&
      viewportHeight > 0
        ? viewportHeight
        : 900;
    const viewportMaxPanel = Math.max(240, viewport - 32);
    const conversationCap = Math.min(
      viewportMaxPanel,
      Math.round(Math.min(Math.max(420, viewport * 0.5), 720)),
    );
    const header = quickChat.querySelector<HTMLElement>(
      ".workbench-quick-chat-header",
    );
    const headerHeight = layoutHeight(header) || 34;
    const inConversation = Boolean(
      quickChat.querySelector(".workbench-thread-island, .chat-messages"),
    );

    if (inConversation) {
      const effectivePanel =
        panelHeight > 0 ? Math.min(panelHeight, conversationCap) : conversationCap;
      const available =
        effectivePanel - headerHeight - composerChrome - MIN_QUICK_CHAT_MESSAGES;
      return Math.max(
        MIN_COMPOSER_HEIGHT,
        Math.min(viewportCap, QUICK_CHAT_MAX_HEIGHT, Math.floor(available)),
      );
    }

    // Blank quick-chat starts with height: "auto" and grows up to the panel cap
    // as the composer expands; never subtract message-list reserve from its
    // current wrapped height.
    const growableAvailable =
      conversationCap - headerHeight - composerChrome - MIN_QUICK_CHAT_HOME_OVERHEAD;
    return Math.max(
      MIN_COMPOSER_HEIGHT,
      Math.min(
        viewportCap,
        QUICK_CHAT_MAX_HEIGHT,
        composeHeight > 0
          ? Math.floor(growableAvailable)
          : conversationCap - QUICK_CHAT_FALLBACK_RESERVE,
      ),
    );
  }

  if (panelHeight > 0) {
    const header = panel.querySelector<HTMLElement>(
      ".ai-header, .workbench-thread-header",
    );
    const headerHeight = layoutHeight(header);
    const available =
      panelHeight - headerHeight - composerChrome - MIN_PANEL_MESSAGES;
    return Math.max(
      MIN_COMPOSER_HEIGHT,
      Math.min(viewportCap, Math.floor(available)),
    );
  }

  return viewportCap;
}

export function clampComposerHeight(
  height: number,
  maxHeightOrViewport?: number,
  explicitMax?: number,
): number {
  if (!Number.isFinite(height)) return MIN_COMPOSER_HEIGHT;
  const limit =
    typeof explicitMax === "number" && Number.isFinite(explicitMax)
      ? Math.max(MIN_COMPOSER_HEIGHT, Math.round(explicitMax))
      : maxComposerHeight(maxHeightOrViewport);
  return Math.round(Math.max(MIN_COMPOSER_HEIGHT, Math.min(limit, height)));
}

export function normalizeSavedComposerHeight(
  saved: number | undefined,
  maxHeight: number,
): number | undefined {
  if (typeof saved !== "number" || !Number.isFinite(saved) || saved <= 0) {
    return undefined;
  }
  return clampComposerHeight(saved, undefined, maxHeight);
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
