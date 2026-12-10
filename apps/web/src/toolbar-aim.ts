import { blockActionsHold } from "./BlockActions";

type Point = { clientX: number; clientY: number };

/** Whether `p` lies in the triangle `a b c`, edges included. */
function inTriangle(p: Point, a: Point, b: Point, c: Point) {
  const side = (u: Point, v: Point) =>
    (v.clientX - u.clientX) * (p.clientY - u.clientY) -
    (v.clientY - u.clientY) * (p.clientX - u.clientX);
  const ab = side(a, b),
    bc = side(b, c),
    ca = side(c, a);
  return !((ab < 0 || bc < 0 || ca < 0) && (ab > 0 || bc > 0 || ca > 0));
}

/**
 * A block's toolbar sits above its top-right corner, over the block before
 * it, so a pointer heading for the toolbar crosses that block first. Like a
 * submenu's grace area, the hover stays with the toolbar's block while the
 * pointer moves within the hull of its last point over that block and the
 * toolbar. Leaving the hull hands the hover over at once; resting in it hands
 * it over after the hold.
 */
export class ToolbarAim {
  private origin?: Point;
  private settling?: ReturnType<typeof setTimeout>;

  /** The pointer is over the block whose toolbar is shown. */
  inside(point: Point) {
    this.reset();
    this.origin = { clientX: point.clientX, clientY: point.clientY };
  }

  /**
   * Whether the pointer, now over something other than the toolbar's block,
   * is still heading for `toolbar`. While it is, `settle` runs once the
   * pointer rests; it should re-evaluate the hover, which then hands over.
   */
  heading(toolbar: Element | null | undefined, point: Point, settle: () => void) {
    const origin = this.origin;
    if (!origin || !toolbar?.isConnected) {
      this.reset();
      return false;
    }
    const r = toolbar.getBoundingClientRect();
    const tl = { clientX: r.left, clientY: r.top },
      tr = { clientX: r.right, clientY: r.top },
      br = { clientX: r.right, clientY: r.bottom },
      bl = { clientX: r.left, clientY: r.bottom };
    // The hull of a point and a rectangle is the rectangle plus the fan of
    // triangles from the point to each of its edges.
    const inside =
      (point.clientX >= r.left &&
        point.clientX <= r.right &&
        point.clientY >= r.top &&
        point.clientY <= r.bottom) ||
      inTriangle(point, origin, tl, tr) ||
      inTriangle(point, origin, tr, br) ||
      inTriangle(point, origin, br, bl) ||
      inTriangle(point, origin, bl, tl);
    if (!inside) {
      this.reset();
      return false;
    }
    clearTimeout(this.settling);
    this.settling = setTimeout(() => {
      this.reset();
      settle();
    }, blockActionsHold);
    return true;
  }

  /** Stops a pending hand-over without ending the aim. */
  pause() {
    clearTimeout(this.settling);
    this.settling = undefined;
  }

  reset() {
    this.pause();
    this.origin = undefined;
  }
}
