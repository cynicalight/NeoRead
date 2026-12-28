import {
  memo,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Document } from "@neoread/core";

type RenderPaper = (
  doc: Document,
  index?: number,
  menu?: (open: boolean) => void,
) => ReactNode;

// Keep overlapping rows out of React's render path during scrolling.
const Cell = memo(function Cell({
  doc,
  index,
  setMenu,
  children,
}: {
  doc: Document;
  index: number;
  setMenu: (id: string | null) => void;
  children: RenderPaper;
}) {
  return children(doc, index, (open) => setMenu(open ? doc.id : null));
});

// The first row gives an estimate for unseen rows. Store corrections for
// measured rows (different bylines, translations and expanded attachments).
function geometry(
  columns: number,
  height: number,
  gap: number,
  sizes: Map<number, number>,
) {
  let sum = 0;
  const changes = [...sizes]
    .sort(([a], [b]) => a - b)
    .map(([row, size]) => {
      sum += size - height;
      return { row, sum };
    });
  const offset = (row: number) => {
    let lo = 0,
      hi = changes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const change = changes[mid];
      if (change && change.row < row) lo = mid + 1;
      else hi = mid;
    }
    return row * (height + gap) + (changes[lo - 1]?.sum ?? 0);
  };
  const locate = (y: number, last: number) => {
    let lo = 0,
      hi = last;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (offset(mid) <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  return { columns, height, gap, offset, locate };
}

export function PaperWindow({
  documents,
  list,
  table,
  selectedId,
  children,
}: {
  documents: Document[];
  list: RefObject<HTMLDivElement | null>;
  table?: boolean;
  selectedId: string | null;
  children: RenderPaper;
}) {
  const [focus, setFocus] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [range, setRange] = useState({ start: 0, end: 16 });
  const [layout, setLayout] = useState(() => geometry(1, 0, 0, new Map()));
  const { columns, gap, offset } = layout;
  const last = Math.ceil(documents.length / columns) - 1;
  const windowed = documents.length > 100;
  useEffect(() => {
    const root = list.current;
    const body = table ? root?.querySelector("tbody") : root;
    const pane = root?.closest<HTMLElement>(".paper-list-pane");
    if (!windowed || !body || !pane) return;
    const owner = (event: Event) => {
      if (!(event.target instanceof Element)) return null;
      const target = event.target.closest<HTMLElement>(
        "[data-paper-id], [data-parent-id]",
      );
      return target?.dataset.paperId ?? target?.dataset.parentId ?? null;
    };
    const onFocus = (event: Event) => setFocus(owner(event));
    const onDrag = (event: Event) => setDrag(owner(event));
    const onEnd = () => setDrag(null);
    body.addEventListener("focusin", onFocus);
    body.addEventListener("dragstart", onDrag);
    body.addEventListener("dragend", onEnd);
    let current = geometry(1, 0, 0, new Map());
    const sizes = new Map<number, number>();
    const update = () => {
      if (!current.height || !pane.clientHeight) return;
      const top =
        pane.getBoundingClientRect().top - body.getBoundingClientRect().top;
      const limit = Math.ceil(documents.length / current.columns) - 1;
      const start = Math.max(0, current.locate(top, limit) - 3);
      const end = Math.min(
        limit,
        current.locate(top + pane.clientHeight, limit) + 3,
      );
      setRange((prev) =>
        prev.start === start && prev.end === end ? prev : { start, end },
      );
    };
    const measure = () => {
      const first = body.firstElementChild;
      if (!first || !pane.clientHeight) return;
      const height = first.getBoundingClientRect().height;
      if (!height) return;
      const style = table ? null : getComputedStyle(body);
      const cols = style ? style.gridTemplateColumns.split(" ").length : 1;
      const spacing = style ? parseFloat(style.rowGap) : 0;
      let changed =
        current.columns !== cols ||
        current.height !== height ||
        current.gap !== spacing;
      if (changed) sizes.clear();
      for (const node of body.querySelectorAll<HTMLElement>(
        "[data-paper-index]",
      )) {
        const index = Number(node.dataset.paperIndex);
        if (index % cols) continue;
        let bottom: Element = node;
        while (
          table &&
          bottom.nextElementSibling?.matches(
            "tr:not([data-paper-id], [aria-hidden])",
          )
        )
          bottom = bottom.nextElementSibling;
        const size =
          bottom.getBoundingClientRect().bottom -
          node.getBoundingClientRect().top;
        const row = index / cols;
        if ((sizes.get(row) ?? height) === size) continue;
        if (size === height) sizes.delete(row);
        else sizes.set(row, size);
        changed = true;
      }
      if (changed) {
        current = geometry(cols, height, spacing, sizes);
        setLayout(current);
      }
      update();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(body);
    for (const node of body.children) observer.observe(node);
    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes)
          if (node instanceof Element) observer.unobserve(node);
        for (const node of record.addedNodes)
          if (node instanceof Element) observer.observe(node);
      }
    });
    mutations.observe(body, { childList: true });
    pane.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      pane.removeEventListener("scroll", update);
      body.removeEventListener("focusin", onFocus);
      body.removeEventListener("dragstart", onDrag);
      body.removeEventListener("dragend", onEnd);
    };
  }, [documents, list, table, windowed]);

  // Keep keyboard neighbors even when the user scrolls away from focus.
  const pinned = useMemo(() => {
    if (!windowed) return [];
    const rows = new Set([0, last]);
    for (const id of [selectedId, focus, drag, menu]) {
      if (!id) continue;
      const index = documents.findIndex((doc) => doc.id === id);
      if (index < 0) continue;
      const row = Math.floor(index / columns);
      rows.add(row);
      if (row > 0) rows.add(row - 1);
      if (row < last) rows.add(row + 1);
    }
    return [...rows];
  }, [documents, windowed, columns, last, selectedId, focus, drag, menu]);
  if (!windowed) return documents.map((doc) => children(doc));
  const rows = new Set(pinned);
  for (let row = range.start; row <= range.end && row <= last; row++)
    rows.add(row);
  const cells: ReactNode[] = [];
  let next = 0;
  for (const row of [...rows].sort((a, b) => a - b)) {
    if (row > next) {
      const height = offset(row) - offset(next) - gap;
      cells.push(
        table ? (
          <tr key={`gap:${row}`} aria-hidden="true" style={{ height }} />
        ) : (
          <div
            key={`gap:${row}`}
            aria-hidden="true"
            style={{ height, gridColumn: "1 / -1" }}
          />
        ),
      );
    }
    for (
      let i = row * columns;
      i < Math.min(documents.length, (row + 1) * columns);
      i++
    ) {
      const doc = documents[i];
      if (!doc) break;
      cells.push(
        <Cell key={doc.id} doc={doc} index={i} setMenu={setMenu}>
          {children}
        </Cell>,
      );
    }
    next = row + 1;
  }
  return cells;
}
