import { reducedMotion } from "../motion";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";

type Anchor = { page: HTMLElement; x: number; y: number };
type Position = {
  anchor?: Anchor;
  scroll: { left: number; top: number };
  width: number;
  height: number;
  scale: number;
};
/** Preserve the page point under the viewport center through panel resizing. */
export class PDFViewport {
  private animation?: Animation;
  private size?: { width: number; height: number };
  private basis?: { width: number; scale: number };
  private anchor?: Anchor;
  private scroll = { left: 0, top: 0 };
  constructor(
    private host: HTMLElement,
    private viewer: PDFViewer,
  ) {}
  reset() {
    this.cancelAnimation();
    if (!this.visible()) return;
    this.size = {
      width: this.host.clientWidth,
      height: this.host.clientHeight,
    };
    this.basis = {
      width: this.host.clientWidth,
      scale: this.viewer.currentScale,
    };
    this.capture();
  }
  remember() {
    if (this.animation || !this.visible()) return;
    if (!this.size) {
      this.reset();
      return;
    }
    // ResizeObserver runs after layout; do not replace the old anchor with new geometry.
    if (
      this.size.width !== this.host.clientWidth ||
      this.size.height !== this.host.clientHeight
    )
      return;
    this.capture();
  }
  position(live = false): Position | undefined {
    if (!this.visible()) return;
    if (live) {
      // Mode capture runs before layout mutation: read the actual current center,
      // even if a scrollbar/resize notification has not committed yet.
      this.cancelAnimation();
      this.capture();
    } else this.remember();
    return {
      anchor: this.anchor,
      scroll: { ...this.scroll },
      width: live ? this.host.clientWidth : this.size!.width,
      height: live ? this.host.clientHeight : this.size!.height,
      scale: this.viewer.currentScale,
    };
  }
  restorePosition(position: Position) {
    if (!this.visible()) return false;
    const { anchor, scroll, width, height, scale } = position;
    const view = this.host.getBoundingClientRect();
    if (anchor?.page.isConnected) {
      const page = anchor.page.getBoundingClientRect();
      this.host.scrollLeft +=
        page.left +
        anchor.x * page.width -
        view.left -
        this.host.clientLeft -
        this.host.clientWidth / 2;
      this.host.scrollTop +=
        page.top +
        anchor.y * page.height -
        view.top -
        this.host.clientTop -
        this.host.clientHeight / 2;
    } else {
      const ratio = this.viewer.currentScale / scale;
      this.host.scrollLeft = Math.max(
        0,
        (scroll.left + width / 2) * ratio - this.host.clientWidth / 2,
      );
      this.host.scrollTop = Math.max(
        0,
        (scroll.top + height / 2) * ratio - this.host.clientHeight / 2,
      );
    }
    // A queued ResizeObserver callback must see this restored point as its basis.
    this.reset();
    return true;
  }
  scaleChanged() {
    // Width is the zoom basis. A scrollbar changing available height must not
    // prevent an explicit zoom from becoming the next resize basis.
    if (this.size?.width === this.host.clientWidth) this.reset();
  }
  /**
   * A zoom gesture settled. Its scale is the basis of the next resize; one
   * settled by a resize still to be followed belongs to the width that resize
   * starts from.
   */
  zoomed() {
    if (!this.size || this.size.width === this.host.clientWidth) this.reset();
    else
      this.basis = { width: this.size.width, scale: this.viewer.currentScale };
  }
  /** The host's width the viewport last took. */
  get width() {
    return this.size?.width;
  }
  private visible() {
    return (
      this.host.isConnected &&
      this.host.clientWidth > 0 &&
      this.host.clientHeight > 0 &&
      Number.isFinite(this.viewer.currentScale) &&
      this.viewer.currentScale > 0 &&
      !this.host.closest("[inert], [data-background]")
    );
  }
  private capture() {
    const view = this.host.getBoundingClientRect();
    const x = view.left + this.host.clientLeft + this.host.clientWidth / 2;
    const y = view.top + this.host.clientTop + this.host.clientHeight / 2;
    let page: HTMLElement | undefined;
    let pageRect: DOMRect | undefined;
    let distance = Infinity;
    for (
      let n = Math.max(0, this.viewer.currentPageNumber - 3);
      n <= this.viewer.currentPageNumber + 1;
      n++
    ) {
      const node = this.viewer.getPageView(n)?.div;
      if (!(node instanceof HTMLElement)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const next =
        Math.max(rect.left - x, x - rect.right, 0) +
        Math.max(rect.top - y, y - rect.bottom, 0);
      if (next < distance) {
        page = node;
        pageRect = rect;
        distance = next;
        if (next === 0) break;
      }
    }
    if (!page || distance > 0) {
      const hit = this.host.ownerDocument
        .elementFromPoint?.(x, y)
        ?.closest<HTMLElement>(".page");
      if (hit && this.host.contains(hit)) {
        page = hit;
        pageRect = hit.getBoundingClientRect();
      }
    }
    this.anchor =
      page && pageRect?.width && pageRect.height
        ? {
            page,
            x: (x - pageRect.left) / pageRect.width,
            y: (y - pageRect.top) / pageRect.height,
          }
        : undefined;
    this.scroll = { left: this.host.scrollLeft, top: this.host.scrollTop };
  }
  cancelAnimation() {
    this.animation?.cancel();
    this.animation = undefined;
  }
  private animateScale(
    oldScale: number,
    scale: number,
    offset: { x: number; y: number },
  ) {
    const element = this.viewer.viewer;
    if (
      !element?.animate ||
      Math.abs(scale - oldScale) < 0.0001 ||
      reducedMotion()
    )
      return;
    const host = this.host.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const origin = `${host.left + this.host.clientLeft + this.host.clientWidth / 2 - rect.left}px ${host.top + this.host.clientTop + this.host.clientHeight / 2 - rect.top}px`;
    // Commit PDF.js geometry once; animate only its visual presentation.
    const animation = element.animate(
      [
        {
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${oldScale / scale})`,
          transformOrigin: origin,
        },
        { transform: "translate(0px, 0px) scale(1)", transformOrigin: origin },
      ],
      { duration: 160, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    );
    this.animation = animation;
    animation.onfinish = () => {
      if (this.animation !== animation) return;
      this.animation = undefined;
      this.capture();
    };
  }
  resize(fitWidth: boolean, updateInsets: () => void, navigating = false) {
    this.cancelAnimation();
    if (!this.visible()) return;
    if (!this.size || !this.basis) {
      // A PDF opened in a collapsed pane had no usable width at pagesinit.
      if (fitWidth) this.viewer.currentScaleValue = "page-width";
      this.reset();
      return;
    }
    const width = this.host.clientWidth,
      height = this.host.clientHeight;
    if (width === this.size.width && height === this.size.height) return;
    // Navigation already follows the current height on each frame. Let it own
    // positioning until it finishes; only a width change needs to take over.
    if (width === this.size.width && navigating) {
      this.reset();
      return;
    }
    const before = this.size,
      anchor = this.anchor,
      scroll = this.scroll;
    let oldScale = this.viewer.currentScale;
    const oldPage = anchor?.page.getBoundingClientRect();
    const oldPoint =
      anchor && oldPage
        ? {
            x: oldPage.left + anchor.x * oldPage.width,
            y: oldPage.top + anchor.y * oldPage.height,
          }
        : undefined;
    updateInsets();
    // Canceling focus commits its visual zoom. Resize from that scale rather
    // than applying a ratio calculated against the pre-animation geometry.
    if (this.viewer.currentScale !== oldScale) {
      this.basis.scale *= this.viewer.currentScale / oldScale;
      oldScale = this.viewer.currentScale;
    }
    if (fitWidth) this.viewer.currentScaleValue = "page-width";
    else {
      // Use a fixed basis so rounding/clamping cannot accumulate over repeated drags.
      const target = Math.max(
        0.1,
        Math.min(5, (this.basis.scale * width) / this.basis.width),
      );
      if (Math.abs(target - oldScale) > 0.0001)
        this.viewer.updateScale({
          scaleFactor: target / oldScale,
          drawingDelay: 100,
        });
    }
    const scale = this.viewer.currentScale;
    const view = this.host.getBoundingClientRect();
    if (anchor?.page.isConnected) {
      const page = anchor.page.getBoundingClientRect();
      this.host.scrollLeft +=
        page.left +
        anchor.x * page.width -
        view.left -
        this.host.clientLeft -
        width / 2;
      this.host.scrollTop +=
        page.top +
        anchor.y * page.height -
        view.top -
        this.host.clientTop -
        height / 2;
    } else {
      const ratio = scale / oldScale;
      this.host.scrollLeft = Math.max(
        0,
        (scroll.left + before.width / 2) * ratio - width / 2,
      );
      this.host.scrollTop = Math.max(
        0,
        (scroll.top + before.height / 2) * ratio - height / 2,
      );
    }
    this.size = {
      width: this.host.clientWidth,
      height: this.host.clientHeight,
    };
    this.capture();
    this.animateScale(
      oldScale,
      scale,
      oldPoint
        ? {
            x: oldPoint.x - view.left - this.host.clientLeft - width / 2,
            y: oldPoint.y - view.top - this.host.clientTop - height / 2,
          }
        : { x: 0, y: 0 },
    );
    return {
      scale,
      widthRatio: width / before.width,
      scaleChanged: Math.abs(scale - oldScale) > 0.0001,
    };
  }
}
