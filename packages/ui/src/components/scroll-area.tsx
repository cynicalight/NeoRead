"use client";

import * as React from "react";
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import { cn } from "@neoread/ui/lib/utils";

/** Blur layers per edge, weakest (innermost) first; see styles/scroll-area.css. */
const EDGE_LAYERS = 3;

function ScrollEdge({ edge }: { edge: "top" | "bottom" }) {
  return (
    <div data-slot="scroll-area-edge" data-edge={edge} aria-hidden>
      {Array.from({ length: EDGE_LAYERS }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

/**
 * Publishes how close the viewport is to each end as 0–1 on the root, so the
 * edge blur grows with the remaining distance instead of switching on.
 */
function useEdgeStrength(
  root: React.RefObject<HTMLDivElement | null>,
  viewport: React.RefObject<HTMLDivElement | null>,
) {
  React.useEffect(() => {
    const rootEl = root.current;
    const el = viewport.current;
    if (!rootEl || !el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const fade =
        parseFloat(
          getComputedStyle(rootEl).getPropertyValue("--scroll-fade"),
        ) || 24;
      const end = el.scrollHeight - el.clientHeight - el.scrollTop;
      rootEl.style.setProperty(
        "--scroll-edge-top",
        String(Math.min(1, Math.max(0, el.scrollTop / fade))),
      );
      rootEl.style.setProperty(
        "--scroll-edge-bottom",
        String(Math.min(1, Math.max(0, end / fade))),
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    el.addEventListener("scroll", schedule, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(schedule);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", schedule);
      observer?.disconnect();
    };
  }, [root, viewport]);
}

function ScrollArea({
  className,
  children,
  viewportRef,
  viewportProps,
  ref,
  ...props
}: ScrollAreaPrimitive.Root.Props & {
  viewportRef?: React.Ref<HTMLDivElement>;
  viewportProps?: ScrollAreaPrimitive.Viewport.Props;
}) {
  const rootEl = React.useRef<HTMLDivElement>(null);
  const viewportEl = React.useRef<HTMLDivElement>(null);
  useEdgeStrength(rootEl, viewportEl);
  const rootRef = React.useMemo(() => mergeRefs(rootEl, ref), [ref]);
  const viewportRefs = React.useMemo(
    () => mergeRefs(viewportEl, viewportRef),
    [viewportRef],
  );
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      ref={rootRef}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        {...viewportProps}
        ref={viewportRefs}
        data-slot="scroll-area-viewport"
        className="size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1"
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollEdge edge="top" />
      <ScrollEdge edge="bottom" />
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

function mergeRefs<T>(...refs: (React.Ref<T> | undefined)[]) {
  return (value: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(value);
      else if (ref) ref.current = value;
    }
  };
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "flex touch-none p-px transition-colors select-none data-[orientation=horizontal]:h-2.5 data-[orientation=horizontal]:flex-col data-[orientation=horizontal]:border-t data-[orientation=horizontal]:border-t-transparent data-[orientation=vertical]:h-full data-[orientation=vertical]:w-2.5 data-[orientation=vertical]:border-l data-[orientation=vertical]:border-l-transparent",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-border"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export { ScrollArea, ScrollBar };
