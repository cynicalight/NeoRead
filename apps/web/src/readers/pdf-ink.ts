import type { Annotation, ReaderAdapter } from "@neoread/core";

type Pen = Parameters<NonNullable<ReaderAdapter["setInkTool"]>>[0];
const svg = "http://www.w3.org/2000/svg";

// Round corners twice, retaining both endpoints. Store the resulting polyline
// so the preview, PDF InkList and appearance stream all trace the same path.
type Point = [number, number];
function smooth(points: Point[]) {
  for (let pass = 0; pass < 2 && points.length > 2; pass++) {
    const next: Point[] = [];
    let last: Point | undefined;
    for (const p of points) {
      if (!last) next.push(p);
      else
        for (const t of [0.25, 0.75])
          next.push([
            last[0] * (1 - t) + p[0] * t,
            last[1] * (1 - t) + p[1] * t,
          ]);
      last = p;
    }
    if (last) next.push(last);
    points = next;
  }
  return points.flat().map((x) => Math.round(x * 1e6) / 1e6);
}

function stroke(color: string, width: number) {
  const line = document.createElementNS(svg, "polyline");
  line.setAttribute("stroke", color);
  line.setAttribute("vector-effect", "non-scaling-stroke");
  line.style.strokeWidth = `calc(${width}px * var(--scale-factor))`;
  return line;
}

function inkLayer(page: HTMLElement) {
  let layer = page.querySelector<SVGSVGElement>(":scope > .pdf-ink");
  if (!layer) {
    layer = document.createElementNS(svg, "svg");
    layer.classList.add("pdf-ink");
    layer.setAttribute("aria-hidden", "true");
    layer.setAttribute("viewBox", "0 0 1 1");
    layer.setAttribute("preserveAspectRatio", "none");
    page.append(layer);
  }
  return layer;
}

export function paintInk(page: HTMLElement, marks?: Annotation[]) {
  const layer = marks
    ? inkLayer(page)
    : page.querySelector<SVGSVGElement>(":scope > .pdf-ink");
  if (!layer) return;
  const stale = new Map(
    Array.from(
      layer.querySelectorAll<SVGPolylineElement>("[data-id]"),
      (line) => [line.dataset.id, line],
    ),
  );
  for (const a of marks ?? []) {
    if (a.location.type !== "pdf" || !a.location.ink)
      continue;
    const existing = stale.get(a.id);
    if (existing) {
      stale.delete(a.id);
      continue;
    }
    const { width, points } = a.location.ink;
    const line = stroke(a.color, width);
    line.dataset.id = a.id;
    line.setAttribute("points", points.join(" "));
    layer.append(line);
  }
  for (const line of stale.values()) line.remove();
  if (!layer.childElementCount) layer.remove();
}

export class PDFInk {
  private cancel?: () => void;
  private pen?: Pen;
  constructor(private host: HTMLElement) {}

  setTool(pen?: Pen) {
    this.cancel?.();
    this.pen = pen;
    this.host.classList.toggle("pdf-drawing", !!pen);
    if (pen) this.host.addEventListener("pointerdown", this.start, true);
    else this.host.removeEventListener("pointerdown", this.start, true);
  }

  private start = (event: PointerEvent) => {
    const pen = this.pen;
    if (
      !pen ||
      this.cancel ||
      event.button !== 0 ||
      !event.isPrimary ||
      !(event.target instanceof Element)
    )
      return;
    const page = event.target.closest<HTMLElement>(".page[data-page-number]");
    if (!page) return;
    event.preventDefault();
    event.stopPropagation();
    const line = stroke(pen.color, pen.width);
    const layer = inkLayer(page);
    layer.append(line);
    const pointer = event.pointerId;
    this.host.setPointerCapture(pointer);
    let points: Point[] = [];
    let spacing = 1.5;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const box = layer.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const x = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
      const y = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
      const last = points.at(-1);
      if (
        last &&
        Math.hypot((x - last[0]) * box.width, (y - last[1]) * box.height) <
          spacing
      )
        return;
      if (points.length >= 1024) {
        points = points.filter((_, i) => i % 2 === 0);
        spacing *= 2;
      }
      points.push([x, y]);
      // Append only the new sample while dragging. Smooth once on release.
      const sample = layer.createSVGPoint();
      sample.x = x;
      sample.y = y;
      line.points.appendItem(sample);
    };
    const finish = (e?: PointerEvent) => {
      if (e && e.pointerId !== pointer) return;
      this.host.removeEventListener("pointermove", move);
      this.host.removeEventListener("lostpointercapture", finish);
      this.host.removeEventListener("pointercancel", finish);
      this.host.removeEventListener("pointerup", finish);
      this.cancel = undefined;
      if (this.host.hasPointerCapture(pointer))
        this.host.releasePointerCapture(pointer);
      if (e?.type === "pointerup") {
        move(e);
        if (points.length >= 2) {
          const path = smooth(points);
          line.setAttribute("points", path.join(" "));
          void pen
            .save({
              type: "pdf",
              page: Number(page.dataset.pageNumber),
              ink: { points: path, width: pen.width },
            })
            .finally(() => line.remove());
          return;
        }
      }
      line.remove();
    };
    this.cancel = finish;
    this.host.addEventListener("pointermove", move);
    this.host.addEventListener("lostpointercapture", finish);
    this.host.addEventListener("pointercancel", finish);
    this.host.addEventListener("pointerup", finish);
    move(event);
  };
}
