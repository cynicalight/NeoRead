import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { t } from "../i18n";

const minWidth = 40;
const keyStep = 16;

/**
 * A Markdown table whose columns resize from a handle on each column's right
 * edge. Columns keep their automatic widths until the first adjustment, which
 * fixes every column at its measured width so only the dragged one changes.
 */
export function ResizableTable({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [widths, setWidths] = useState<number[] | null>(null);
  const [edges, setEdges] = useState<number[]>([]);

  const measure = useCallback(() => {
    const row = table.current?.rows[0];
    const origin = frame.current?.getBoundingClientRect().left;
    if (!row || origin === undefined) return;
    setEdges(
      Array.from(
        row.cells,
        (cell) => cell.getBoundingClientRect().right - origin,
      ),
    );
  }, []);

  useLayoutEffect(() => {
    measure();
    const element = table.current;
    if (!element) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  const current = () =>
    widths ??
    Array.from(
      table.current?.rows[0]?.cells ?? [],
      (cell) => cell.getBoundingClientRect().width,
    );
  const resize = (base: number[], index: number, width: number) => {
    const next = [...base];
    next[index] = Math.max(minWidth, Math.round(width));
    setWidths(next);
  };

  const startDrag = (index: number, event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Keep the drag from selecting text or reaching paragraph handlers.
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const base = current();
    const start = event.clientX;
    handle.setPointerCapture(event.pointerId);
    handle.dataset.dragging = "";
    const move = (e: globalThis.PointerEvent) =>
      resize(base, index, base[index] + e.clientX - start);
    const end = () => {
      delete handle.dataset.dragging;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  const step = (index: number, event: KeyboardEvent<HTMLDivElement>) => {
    const delta =
      event.key === "ArrowLeft"
        ? -keyStep
        : event.key === "ArrowRight"
          ? keyStep
          : 0;
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const base = current();
    resize(base, index, base[index] + delta);
  };

  return (
    <div className="markdown-table">
      <div ref={frame} className="resizable-table">
        <table
          ref={table}
          data-resized={widths ? "" : undefined}
          style={
            widths
              ? {
                  tableLayout: "fixed",
                  width: widths.reduce((sum, width) => sum + width, 0),
                  minWidth: 0,
                }
              : undefined
          }
        >
          {widths && (
            <colgroup>
              {widths.map((width, i) => (
                <col key={i} style={{ width }} />
              ))}
            </colgroup>
          )}
          {children}
        </table>
        {edges.map((left, i) => (
          <div
            key={i}
            role="separator"
            aria-orientation="vertical"
            aria-label={t("调整第 {{column}} 列宽度", { column: i + 1 })}
            aria-valuenow={Math.round(widths?.[i] ?? 0) || undefined}
            tabIndex={0}
            className="table-column-handle"
            style={{ left }}
            onPointerDown={(event) => startDrag(i, event)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => step(i, event)}
          />
        ))}
      </div>
    </div>
  );
}
