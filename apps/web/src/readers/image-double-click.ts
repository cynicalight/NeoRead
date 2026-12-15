/**
 * The longest gap between the two clicks of an image double-click. Shorter
 * than the system double-click time on purpose: only a quick double-click
 * opens the original, and a single click never waits for it.
 */
export const imageDoubleClickWindow = 300;
// The pointer must stay put; a focused image may move away under it.
const imageDoubleClickSlop = 5;

type ClickPoint = Pick<MouseEvent, "clientX" | "clientY" | "timeStamp">;

/**
 * Recognizes a quick double-click on an image block. The first click keeps
 * its usual effect (focusing the block), which may scroll the image away from
 * the pointer, so the second click matches by time and screen position rather
 * than by what is under the pointer then. Only the browser's second click
 * (detail 2) completes the pair: if a link or annotation took that click
 * without reaching here, a third one at the same spot cannot open the image.
 */
export class ImageDoubleClick {
  private last?: { id: string; at: number; x: number; y: number };
  private opened?: number;

  /**
   * Whether a click completes a quick double-click on an image; returns that
   * image's block id. Otherwise remembers `imageId`, the image block this
   * click landed on, for the next click.
   */
  click(event: ClickPoint & { detail: number }, imageId?: string) {
    const last = this.last;
    this.last = undefined;
    if (
      last &&
      event.detail === 2 &&
      event.timeStamp - last.at <= imageDoubleClickWindow &&
      Math.hypot(event.clientX - last.x, event.clientY - last.y) <=
        imageDoubleClickSlop
    ) {
      this.opened = event.timeStamp;
      return last.id;
    }
    // Keyboard activation (detail 0) is not part of a double-click.
    if (imageId && event.detail === 1)
      this.last = {
        id: imageId,
        at: event.timeStamp,
        x: event.clientX,
        y: event.clientY,
      };
  }

  /**
   * A click on a link or other control: it keeps its own action and ends any
   * pending double-click, since the image may have moved to expose it.
   */
  cancel() {
    this.last = undefined;
    return undefined;
  }

  /** Whether a dblclick belongs to the double-click that opened an image. */
  opens(event: Pick<MouseEvent, "timeStamp">) {
    return this.opened !== undefined && event.timeStamp - this.opened < 100;
  }
}

/** The second click of a double-click selects a word; the preview drops it. */
export function clearDoubleClickSelection() {
  window.getSelection()?.removeAllRanges();
}
