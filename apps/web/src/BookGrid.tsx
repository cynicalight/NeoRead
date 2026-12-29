import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Document } from "@neoread/core";

type RenderBook = (
  doc: Document,
  index: number,
  windowed: boolean,
  menuRef: React.RefCallback<HTMLDivElement> | undefined,
) => React.ReactNode;

// Scrolling changes the range, not the props of cards in overlapping rows.
const BookCell = memo(function BookCell({
  doc,
  index,
  windowed,
  setMenu,
  children,
}: {
  doc: Document;
  index: number;
  windowed: boolean;
  setMenu: React.Dispatch<React.SetStateAction<{ id: string } | null>>;
  children: RenderBook;
}) {
  const menuRef = useCallback(
    (popup: HTMLDivElement | null) => {
      if (!popup) return;
      const source = { id: doc.id };
      setMenu(source);
      return () => {
        // Base UI restores focus in a microtask after the popup unmounts.
        // A newer menu (even on this book) owns a different source.
        requestAnimationFrame(() => {
          setMenu((current) => (current === source ? null : current));
        });
      };
    },
    [doc.id, setMenu],
  );
  return children(doc, index, windowed, windowed ? menuRef : undefined);
});

export function BookGrid({
  documents,
  view,
  bilingual,
  children,
}: {
  documents: Document[];
  view: "list" | "grid";
  bilingual: boolean;
  children: RenderBook;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string } | null>(null);
  const [range, setRange] = useState({
    columns: 1,
    height: 0,
    gap: 0,
    start: 0,
    end: 12,
  });
  const windowed = documents.length > 100;
  const first = documents[0]?.id;
  useLayoutEffect(() => {
    const node = grid.current;
    const pane = node?.closest<HTMLElement>(".book-list-pane");
    const card = node?.firstElementChild;
    if (!windowed || !node || !card || !pane) return;
    // CSS owns auto-fill, cover aspect ratio and the space for bilingual titles.
    // Keep the first row intrinsic so it remains measurable after a resize.
    let columns = 1,
      height = 0,
      gap = 0;
    const update = () => {
      const stride = height + gap;
      if (!stride || !pane.clientHeight) return;
      const top =
        pane.getBoundingClientRect().top - node.getBoundingClientRect().top;
      const start = Math.max(0, Math.floor(top / stride) - 2);
      const end = Math.ceil((top + pane.clientHeight) / stride) + 2;
      setRange((prev) =>
        prev.start === start &&
        prev.end === end &&
        prev.height === height &&
        prev.gap === gap &&
        prev.columns === columns
          ? prev
          : { start, end, height, gap, columns },
      );
    };
    const measure = () => {
      const style = getComputedStyle(node);
      columns = style.gridTemplateColumns.split(" ").length;
      height = card.getBoundingClientRect().height;
      gap = parseFloat(style.rowGap);
      update();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    observer.observe(pane);
    observer.observe(node);
    if (node.parentElement) observer.observe(node.parentElement);
    pane.addEventListener("scroll", update, { passive: true });
    return () => {
      pane.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [windowed, first, view, bilingual]);

  const { columns, height, gap, start, end } = range;
  const cells: React.ReactNode[] = [];
  // Keep both ends for Tab entry. Whole-row spacers let auto-fill recompute
  // its column count without generating implicit columns on narrower panes.
  const last = Math.ceil(documents.length / columns) - 1;
  const rows = new Set([0, last]);
  if (windowed) {
    for (let row = start; row < end && row <= last; row++) rows.add(row);
    for (const id of [focus, drag, menu?.id]) {
      if (!id) continue;
      const index = documents.findIndex((doc) => doc.id === id);
      if (index < 0) continue;
      const row = Math.floor(index / columns);
      rows.add(row);
      if (id === focus) {
        if (row > 0) rows.add(row - 1);
        if (row < last) rows.add(row + 1);
      }
    }
  }
  let next = 0;
  for (const row of windowed ? [...rows].sort((a, b) => a - b) : [0]) {
    const skipped = row - next;
    if (skipped > 0) {
      cells.push(
        <div
          key={`gap:${row}`}
          aria-hidden="true"
          style={{
            gridColumn: "1 / -1",
            height: skipped * (height + gap) - gap,
          }}
        />,
      );
    }
    const limit = windowed ? (row + 1) * columns : documents.length;
    for (let i = row * columns; i < limit; i++) {
      const doc = documents[i];
      if (!doc) break;
      cells.push(
        <BookCell
          key={doc.id}
          doc={doc}
          index={i}
          windowed={windowed}
          setMenu={setMenu}
        >
          {children}
        </BookCell>,
      );
    }
    next = row + 1;
  }
  return (
    <div
      ref={grid}
      className={`book-grid ${view === "list" ? "book-list" : ""}`}
      data-bilingual-titles={bilingual || undefined}
      onFocusCapture={
        windowed
          ? (event) =>
              setFocus(
                event.target.closest<HTMLElement>(".book-card")?.dataset
                  .bookId ?? null,
              )
          : undefined
      }
      onBlurCapture={
        windowed
          ? (event) => {
              // Tab blurs the cover before the offscreen title receives focus.
              if (!event.currentTarget.contains(event.relatedTarget))
                setFocus(null);
            }
          : undefined
      }
      onDragStartCapture={
        windowed
          ? (event) => {
              if (event.target instanceof Element)
                setDrag(
                  event.target.closest<HTMLElement>(".book-card")?.dataset
                    .bookId ?? null,
                );
            }
          : undefined
      }
      onDragEndCapture={windowed ? () => setDrag(null) : undefined}
    >
      {cells}
    </div>
  );
}
