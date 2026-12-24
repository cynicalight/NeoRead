import type { PointerEvent as ReactPointerEvent } from "react";
import type { PaperColumn } from "@neoread/core";

/** Keyboard step for resize separators, in CSS pixels. */
export const resizeStep = 16;
export const detailWidthRange = { min: 280, max: 720 };
type ColumnWidths = Partial<Record<"title" | PaperColumn, number>>;

/** Measure the unwrapped header, including controls and cell padding. */
export function columnMinimums(root: Element): ColumnWidths {
  return Object.fromEntries(
    Array.from(root.querySelectorAll<HTMLElement>("th[data-column]")).map(
      (cell) => {
        const heading = cell.querySelector<HTMLElement>(
          ".paper-column-heading",
        );
        const style = getComputedStyle(cell);
        return [
          cell.dataset.column,
          Math.ceil(
            (heading?.getBoundingClientRect().width ?? 0) +
              (parseFloat(style.paddingLeft) || 0) +
              (parseFloat(style.paddingRight) || 0),
          ),
        ];
      },
    ),
  );
}

/**
 * Follows a horizontal drag from a resize handle until release. The page keeps
 * the resize cursor and does not select text while dragging.
 */
export function dragHorizontally(
  event: ReactPointerEvent<HTMLElement>,
  move: (dx: number) => void,
  end: () => void,
) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget,
    start = event.clientX;
  handle.setPointerCapture?.(event.pointerId);
  document.body.dataset.resizing = "";
  const onMove = (e: PointerEvent) => move(e.clientX - start);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", finish);
    handle.removeEventListener("pointercancel", finish);
    handle.removeEventListener("lostpointercapture", finish);
    delete document.body.dataset.resizing;
    if (handle.hasPointerCapture?.(event.pointerId))
      handle.releasePointerCapture(event.pointerId);
    end();
  };
  handle.addEventListener("pointermove", onMove);
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("lostpointercapture", finish);
  return finish;
}

/**
 * Move a boundary by growing the column opposite the drag direction and
 * compressing columns in that direction, nearest first. Stop when they reach
 * their minimums; only rightward movement may consume trailing spare space.
 * Both sides contain visible columns in display order.
 */
export function resizeBoundary(
  widths: Partial<Record<"title" | PaperColumn, number>>,
  left: readonly ("title" | PaperColumn)[],
  right: readonly ("title" | PaperColumn)[],
  dx: number,
  minimums: ColumnWidths,
  spareWidth = 0,
): { widths: ColumnWidths; spareWidth: number } {
  const minWidth = (column: "title" | PaperColumn) => minimums[column] ?? 0;
  const forward = dx >= 0;
  const shrinking = forward ? right : [...left].reverse();
  const growing = forward ? left.at(-1) : right[0];
  const widthOf = (column: "title" | PaperColumn) =>
    widths[column] ?? minWidth(column);
  const available = shrinking.reduce(
    (sum, column) => sum + Math.max(0, widthOf(column) - minWidth(column)),
    forward ? Math.max(0, spareWidth) : 0,
  );
  const moved = Math.min(available, Math.abs(Math.round(dx)));
  const next: Partial<Record<"title" | PaperColumn, number>> = {};
  if (growing) next[growing] = widthOf(growing) + moved;
  let remaining = moved;
  for (const column of shrinking) {
    const width = widthOf(column);
    const taken = Math.min(remaining, Math.max(0, width - minWidth(column)));
    next[column] = width - taken;
    remaining -= taken;
    if (remaining <= 0) break;
  }
  // Freeze a flexible title when using or releasing trailing spare space.
  // If the title itself was resized, its new width in `next` takes precedence.
  const changedWidths = {
    ...((remaining > 0 || !right.length) && widths.title !== undefined
      ? { title: widths.title }
      : {}),
    ...next,
  };
  return {
    widths: changedWidths,
    spareWidth: Math.max(
      0,
      spareWidth + (!growing ? moved : forward ? -remaining : 0),
    ),
  };
}

/**
 * Fit visible column widths into the table's available width. Saved widths
 * are preferences; when they would overflow, columns give up width above
 * their minimums in proportion, then scale below minimums as a last resort.
 * A title without a width is flexible and keeps at least its minimum. A
 * measured title can also grow to fill space released by the detail tray.
 */
export function fitColumnWidths(
  widths: ColumnWidths,
  visible: readonly ("title" | PaperColumn)[],
  available: number,
  minimums: ColumnWidths,
  keepTrailingSpace = false,
): ColumnWidths {
  if (available <= 0) return widths;
  const fixed = visible.filter((column) => widths[column] !== undefined);
  const reserve =
    visible.includes("title") && widths.title === undefined
      ? Math.max(160, minimums.title ?? 0)
      : 0;
  const target = Math.max(0, available - reserve);
  const width = (column: "title" | PaperColumn) => widths[column] ?? 0;
  const minimum = (column: "title" | PaperColumn) =>
    Math.min(width(column), minimums[column] ?? 0);
  const total = fixed.reduce((sum, column) => sum + width(column), 0);
  if (
    !keepTrailingSpace &&
    total < target &&
    widths.title !== undefined &&
    visible.includes("title")
  )
    return { ...widths, title: widths.title + (target - total) };
  if (total <= target) return widths;
  const floor = fixed.reduce((sum, column) => sum + minimum(column), 0);
  const excess = total - target;
  const next = { ...widths };
  for (const column of fixed)
    next[column] = Math.floor(
      total - floor >= excess
        ? width(column) -
            ((width(column) - minimum(column)) * excess) / (total - floor)
        : (minimum(column) * target) / floor,
    );
  return next;
}

export const clampDetailWidth = (width: number) =>
  Math.round(
    Math.min(detailWidthRange.max, Math.max(detailWidthRange.min, width)),
  );
