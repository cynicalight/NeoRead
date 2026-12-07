interface Layer {
  element: HTMLElement;
  /** Client corner as laid out when the preview began. */
  left: number;
  top: number;
  transform: string;
  origin: string;
  transition: string;
  willChange: string;
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

/**
 * Shows a zoom gesture as a transform of the pages already painted. Laying the
 * pages out at every step of a pinch or a wheel costs more than a frame, so
 * steps were skipped and the zoom jumped; a transform is applied by the
 * compositor alone. The layout takes the final scale once the gesture settles.
 */
export class PDFZoomPreview {
  private layers?: Layer[];
  /**
   * The host's client box, the document's vertical extent and a page's
   * horizontal one, as laid out.
   */
  private view = { left: 0, top: 0, width: 0, height: 0 };
  private extent = { top: 0, height: 0 };
  private page?: { left: number; width: number };
  private scroll = { left: 0, top: 0 };
  /** How far scrolling has moved the layers since the preview began. */
  private shift = { x: 0, y: 0 };
  // A laid-out client point `p` is shown at `scale * p + offset`. `free` is
  // the offset the zoom point alone asks for, so that what the layout could
  // not show under the pointer returns there as soon as it can.
  private scale = 1;
  private offset = { x: 0, y: 0 };
  private free = { x: 0, y: 0 };
  private point = { x: NaN, y: NaN };
  /**
   * Holds the scroll range the pages had when the preview began. Scaled-down
   * layers overflow less, and the browser clamped the scroll position to the
   * shrinking range between two steps: the pages slid sideways, and the
   * preview took the clamp for scrolling and kept the pages there.
   */
  private extentMarker?: HTMLElement;
  /** `pages` is the child of the scrolling `host` that holds the pages. */
  constructor(
    private host: HTMLElement,
    private pages: HTMLElement,
  ) {}
  get active() {
    return !!this.layers;
  }
  /** The shown size as a ratio of the laid-out size. */
  get ratio() {
    return this.scale;
  }
  private begin(page?: HTMLElement) {
    const host = this.host;
    const box = host.getBoundingClientRect();
    this.view = {
      left: box.left + host.clientLeft,
      top: box.top + host.clientTop,
      width: host.clientWidth,
      height: host.clientHeight,
    };
    const rect = page?.getBoundingClientRect();
    this.page = rect?.width
      ? { left: rect.left, width: rect.width }
      : undefined;
    const pages = this.pages.getBoundingClientRect();
    this.extent = { top: pages.top, height: pages.height };
    this.scroll = { left: host.scrollLeft, top: host.scrollTop };
    this.shift = { x: 0, y: 0 };
    this.scale = 1;
    this.offset = { x: 0, y: 0 };
    this.free = { x: 0, y: 0 };
    this.point = { x: NaN, y: NaN };
    this.layers = [];
    // Every layer of the scroll container: the pages and what sits on them.
    for (const element of host.children) {
      if (!(element instanceof HTMLElement)) continue;
      const rect = element.getBoundingClientRect();
      this.layers.push({
        element,
        left: rect.left,
        top: rect.top,
        transform: element.style.transform,
        origin: element.style.transformOrigin,
        transition: element.style.transition,
        willChange: element.style.willChange,
      });
      element.style.transformOrigin = "0 0";
      element.style.willChange = "transform";
    }
    const marker = (this.extentMarker ??= document.createElement("div"));
    marker.setAttribute("aria-hidden", "true");
    marker.style.cssText = `position:absolute;left:${host.scrollWidth - 1}px;top:${host.scrollHeight - 1}px;width:1px;height:1px;visibility:hidden;pointer-events:none`;
    host.append(marker);
    return this.layers;
  }
  /**
   * Scales the pages to `ratio` of their laid-out size, keeping what is under
   * the client point (`x`, `y`) in place as far as scrolling could once the
   * pages are laid out: a page narrower than the view stays centered, and the
   * document's edges stay at the view's. `page` is one of the pages, measured
   * when a preview begins. `glide` eases to the size over that many
   * milliseconds instead of cutting, for input that arrives in whole steps.
   */
  show(ratio: number, x: number, y: number, glide = 0, page?: HTMLElement) {
    const layers = this.layers ?? this.begin(page);
    const { view, offset, free, host } = this;
    // Scrolling moves the layers without changing their transform.
    const shift = {
      x: this.scroll.left - host.scrollLeft,
      y: this.scroll.top - host.scrollTop,
    };
    const dx = (1 - this.scale) * (shift.x - this.shift.x),
      dy = (1 - this.scale) * (shift.y - this.shift.y);
    offset.x += dx;
    offset.y += dy;
    this.shift = shift;
    // A new zoom point holds what is shown under it now.
    if (x !== this.point.x || y !== this.point.y) {
      this.point = { x, y };
      free.x = offset.x;
      free.y = offset.y;
    } else {
      free.x += dx;
      free.y += dy;
    }
    const step = ratio / this.scale;
    offset.x = free.x = x - step * (x - free.x);
    offset.y = free.y = y - step * (y - free.y);
    this.scale = ratio;
    // A hidden reader has no view to keep the pages in.
    if (view.width && view.height) {
      if (this.page) {
        const left = ratio * (this.page.left + shift.x),
          width = ratio * this.page.width;
        if (width > view.width)
          offset.x = clamp(
            offset.x,
            view.left + view.width - width - left,
            view.left - left,
          );
        else {
          // The layout centers a narrow page where it already is, or in the
          // view once it has shrunk to fit.
          const center =
            this.page.width <= view.width
              ? this.page.left + this.page.width / 2
              : view.left + view.width / 2;
          offset.x = center - width / 2 - left;
        }
      }
      const top = ratio * (this.extent.top + shift.y),
        height = ratio * this.extent.height;
      offset.y =
        height > view.height
          ? clamp(
              offset.y,
              view.top + view.height - height - top,
              view.top - top,
            )
          : view.top - top;
    }
    for (const layer of layers) {
      // The layer scales about its own corner; move that corner to where the
      // zoom shows it.
      const tx = offset.x + (ratio - 1) * (layer.left + shift.x),
        ty = offset.y + (ratio - 1) * (layer.top + shift.y);
      // Translation and scale ease together, so the zoom point stays put
      // through the glide as well.
      layer.element.style.transition = glide
        ? `transform ${glide}ms ease-out`
        : "none";
      layer.element.style.transform = `translate(${tx}px, ${ty}px) scale(${ratio})`;
    }
  }
  /** Removes the transform, leaving the pages as they are laid out. */
  clear() {
    this.extentMarker?.remove();
    for (const layer of this.layers ?? []) {
      const style = layer.element.style;
      style.transform = layer.transform;
      style.transformOrigin = layer.origin;
      style.willChange = layer.willChange;
      style.transition = layer.transition;
    }
    this.layers = undefined;
    this.scale = 1;
  }
}
