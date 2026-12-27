import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Maximize2, Quote, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { t } from "../i18n";
import {
  anchorShift,
  maxZoom,
  minZoom,
  stepZoom,
  wheelZoom,
} from "./mermaid-zoom";

export function IconAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function ZoomControls({
  zoom,
  onZoom,
}: {
  zoom: number;
  onZoom: (zoom: number) => void;
}) {
  return (
    <>
      <IconAction
        label={t("缩小")}
        disabled={zoom <= minZoom}
        onClick={() => onZoom(stepZoom(zoom, -1))}
      >
        <ZoomOut aria-hidden="true" />
      </IconAction>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="xs"
              className="mermaid-zoom-level"
              aria-label={t("重置缩放（当前 {{percent}}%）", {
                percent: Math.round(zoom * 100),
              })}
              onClick={() => onZoom(1)}
            />
          }
        >
          {Math.round(zoom * 100)}%
        </TooltipTrigger>
        <TooltipContent>{t("重置缩放")}</TooltipContent>
      </Tooltip>
      <IconAction
        label={t("放大")}
        disabled={zoom >= maxZoom}
        onClick={() => onZoom(stepZoom(zoom, 1))}
      >
        <ZoomIn aria-hidden="true" />
      </IconAction>
    </>
  );
}

export function FullscreenButton({ onOpen }: { onOpen: () => void }) {
  return (
    <IconAction label={t("全屏查看")} onClick={onOpen}>
      <Maximize2 aria-hidden="true" />
    </IconAction>
  );
}

/** The pointer and its relative position over the SVG before a zoom. */
type Anchor = { x: number; y: number; fx: number; fy: number };

/**
 * A diagram drawn at `zoom` times its natural width. The SVG is resized rather
 * than transformed, so the block's own scrolling covers the zoomed diagram:
 * wide diagrams still scroll sideways, Ctrl/Cmd + wheel zooms around the
 * pointer, a plain wheel scrolls as usual, and dragging pans an overflowing
 * diagram.
 */
export function ZoomableDiagram({
  svg,
  zoom,
  onZoom,
  className,
}: {
  svg: string;
  zoom: number;
  onZoom: (zoom: number) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor>(undefined);
  const latest = useRef({ zoom, onZoom });
  useLayoutEffect(() => {
    latest.current = { zoom, onZoom };
  });
  const drag = useRef<{
    pointer: number;
    x: number;
    y: number;
    left: number;
    top: number;
  }>(undefined);
  const [pannable, setPannable] = useState(false);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const scroller = ref.current;
    const element = scroller?.querySelector<SVGSVGElement | HTMLImageElement>(
      "svg, img",
    );
    const width = Number(
      element
        ?.getAttribute("viewBox")
        ?.trim()
        .split(/[\s,]+/)[2],
    );
    if (!scroller || !element) return;
    if (element instanceof HTMLImageElement) {
      element.style.width = `${zoom * 100}%`;
    } else if (width) {
      element.style.maxWidth = "none";
      element.setAttribute("width", String(Math.ceil(width * zoom)));
      element.removeAttribute("height");
    }
    const point = anchor.current;
    anchor.current = undefined;
    if (point) {
      // Padding and the centering margin do not scale with the diagram, so
      // measure the resized SVG and scroll its anchored point back under the
      // pointer.
      const shift = anchorShift(point, element.getBoundingClientRect());
      scroller.scrollLeft += shift.x;
      scroller.scrollTop += shift.y;
    }
  }, [svg, zoom]);

  useEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const measure = () =>
      setPannable(
        scroller.scrollWidth > scroller.clientWidth + 1 ||
          scroller.scrollHeight > scroller.clientHeight + 1,
      );
    measure();
    // Zooming resizes the SVG; panel resizes change the visible width.
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(scroller);
    const content = scroller.querySelector("svg, img");
    if (content) observer?.observe(content);
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { zoom: current, onZoom: apply } = latest.current;
      const next = wheelZoom(current, event);
      if (next === current) return;
      const box = scroller.querySelector("svg, img")?.getBoundingClientRect();
      anchor.current =
        box && box.width && box.height
          ? {
              x: event.clientX,
              y: event.clientY,
              fx: (event.clientX - box.left) / box.width,
              fy: (event.clientY - box.top) / box.height,
            }
          : undefined;
      apply(next);
    };
    scroller.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer?.disconnect();
      scroller.removeEventListener("wheel", wheel);
    };
  }, [svg]);

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    const scroller = ref.current;
    if (!scroller || !pannable) return;
    // The diagram owns gestures on it: keep enclosing cards and panels from
    // starting their own drag or pointer capture, whatever the pointer.
    event.stopPropagation();
    // Touch already pans natively, so leave its default scrolling alone.
    if (event.pointerType === "touch" || event.button !== 0) return;
    event.preventDefault();
    scroller.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: scroller.scrollLeft,
      top: scroller.scrollTop,
    };
    setDragging(true);
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const scroller = ref.current;
    const start = drag.current;
    if (!scroller || !start || event.pointerId !== start.pointer) return;
    event.stopPropagation();
    // A release outside the window may never reach us; stop once no button
    // is held.
    if ((event.buttons & 1) === 0) return endDrag();
    scroller.scrollLeft = start.left - (event.clientX - start.x);
    scroller.scrollTop = start.top - (event.clientY - start.y);
  };
  function endDrag(event?: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || (event && event.pointerId !== start.pointer)) return;
    event?.stopPropagation();
    drag.current = undefined;
    setDragging(false);
    const scroller = ref.current;
    if (scroller?.hasPointerCapture(start.pointer))
      scroller.releasePointerCapture(start.pointer);
  }

  const image = svg.startsWith("data:");
  return (
    <div
      ref={ref}
      className={className ? `mermaid-diagram ${className}` : "mermaid-diagram"}
      role="img"
      aria-label={image ? t("SVG 图表") : t("Mermaid 图表")}
      data-pannable={pannable || undefined}
      data-dragging={dragging || undefined}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    >
      {image ? (
        <img alt="" draggable={false} src={svg} />
      ) : (
        // Only Mermaid's strict renderer supplies inline markup.
        <div dangerouslySetInnerHTML={{ __html: svg }} />
      )}
    </div>
  );
}

/** The diagram in a large dialog with its own zoom; Esc closes it. */
export function MermaidViewer({
  svg,
  onClose,
  onQuote,
}: {
  svg: string;
  onClose: () => void;
  onQuote?: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="mermaid-viewer-dialog">
        <DialogHeader className="mermaid-viewer-header">
          <DialogTitle>
            {svg.startsWith("data:") ? t("SVG 图表") : t("Mermaid 图表")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("按住 Ctrl 或 ⌘ 滚动滚轮缩放，拖动平移")}
          </DialogDescription>
          <span className="mermaid-viewer-zoom">
            <ZoomControls zoom={zoom} onZoom={setZoom} />
            {onQuote && (
              <IconAction
                label={t("引用图表")}
                onClick={() => {
                  onQuote();
                  onClose();
                }}
              >
                <Quote aria-hidden="true" />
              </IconAction>
            )}
          </span>
        </DialogHeader>
        <ZoomableDiagram
          svg={svg}
          zoom={zoom}
          onZoom={setZoom}
          className="mermaid-viewer-canvas"
        />
      </DialogContent>
    </Dialog>
  );
}
