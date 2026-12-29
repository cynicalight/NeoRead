import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Document } from "@neoread/core";
import { panelMemory } from "../panel-memory";

// One logical position per view and layout. Never retain the document array.
const positions = panelMemory<{
  order: string;
  id: string;
  index: number;
  inset: number;
}>();

type RenderPaper = (
  doc: Document,
  index: number,
  menu: (open: boolean) => void,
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
  memoryKey,
  order,
  childRowCount,
  visibleColumns,
  showAuthors,
  showBilingualTitles,
  children,
}: {
  documents: Document[];
  list: RefObject<HTMLDivElement | null>;
  table?: boolean;
  selectedId: string | null;
  memoryKey: string;
  order: string;
  // Offscreen rows cannot report size changes through ResizeObserver.
  childRowCount?: number;
  visibleColumns?: string;
  showAuthors: boolean;
  showBilingualTitles: boolean;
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
  const pending = useRef<{
    pane: HTMLElement;
    index: number;
    inset: number;
  } | null>(null);
  const applied = useRef<number | null>(null);
  // Apply only once the new spacers exist, or the browser clamps scrollTop.
  useLayoutEffect(() => {
    if (pending.current) {
      const { pane, index, inset } = pending.current;
      const anchor = pane.querySelector(`[data-paper-index="${index}"]`);
      if (anchor)
        pane.scrollTop +=
          anchor.getBoundingClientRect().top -
          pane.getBoundingClientRect().top +
          inset;
      applied.current = pane.scrollTop;
      pending.current = null;
    }
  }, [layout]);
  useEffect(() => {
    const root = list.current;
    const body = table ? root?.querySelector("tbody") : root;
    const pane = root?.closest<HTMLElement>(".paper-list-pane");
    if (!body || !pane) return;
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
    const detach = () => {
      body.removeEventListener("focusin", onFocus);
      body.removeEventListener("dragstart", onDrag);
      body.removeEventListener("dragend", onEnd);
    };
    if (positions.get(memoryKey)?.order !== order) {
      positions.delete(memoryKey);
      pane.scrollTop = 0;
    }
    if (!documents.length) return detach;
    let current = geometry(1, 0, 0, new Map());
    const sizes = new Map<number, number>();
    const viewportTop = () =>
      pane.getBoundingClientRect().top - body.getBoundingClientRect().top;
    const update = (top: number, remember = true) => {
      const limit = Math.ceil(documents.length / current.columns) - 1;
      // The saved inset can exceed the estimate for an unmounted row. Mount
      // that row directly and keep its identity until we measure it.
      const anchor = pending.current;
      const row = anchor
        ? Math.floor(anchor.index / current.columns)
        : current.locate(top, limit);
      const index = row * current.columns;
      const doc = documents[index];
      const previous = positions.get(memoryKey);
      if (doc && remember && !anchor) {
        // Reflow can put the anchor in the middle of the first visible row.
        const keep =
          previous && Math.floor(previous.index / current.columns) === row;
        positions.set(memoryKey, {
          order,
          id: keep ? previous.id : doc.id,
          index: keep ? previous.index : index,
          inset: top - current.offset(row),
        });
      }
      if (!windowed) return;
      const start = Math.max(0, row - 3);
      const end = Math.min(
        limit,
        current.locate(top + pane.clientHeight, limit) + 3,
      );
      setRange((prev) =>
        prev.start === start && prev.end === end ? prev : { start, end },
      );
    };
    const onScroll = () => {
      if (!current.height || !pane.clientHeight) return;
      // Scroll events from our own correction can arrive before the next
      // ResizeObserver delivery. Do not replace the anchor with an estimate.
      if (pane.scrollTop === applied.current) return;
      applied.current = null;
      pending.current = null;
      update(viewportTop());
    };
    const measure = () => {
      const first = body.firstElementChild;
      if (!first || !pane.clientHeight) return;
      const height = first.getBoundingClientRect().height;
      if (!height) return;
      const style = table ? null : getComputedStyle(body);
      const cols = style ? style.gridTemplateColumns.split(" ").length : 1;
      const spacing = style ? parseFloat(style.rowGap) || 0 : 0;
      const reflow =
        current.columns !== cols ||
        current.height !== height ||
        current.gap !== spacing;
      let changed = reflow;
      if (reflow) sizes.clear();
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
      if (!changed) {
        // A taller pane may need more rows even if their sizes stayed the same.
        if (!pending.current) update(viewportTop(), false);
        return;
      }
      current = geometry(cols, height, spacing, sizes);
      const top = viewportTop();
      const saved = positions.get(memoryKey);
      let target = top;
      if (saved) {
        let index = saved.index;
        if (documents[index]?.id !== saved.id) {
          const found = documents.findIndex((doc) => doc.id === saved.id);
          index = found < 0 ? Math.min(index, documents.length - 1) : found;
          const replacement = documents[index];
          if (replacement)
            positions.set(memoryKey, { ...saved, index, id: replacement.id });
        }
        target = current.offset(Math.floor(index / cols)) + saved.inset;
        pending.current = { pane, index, inset: saved.inset };
      }
      setLayout(current);
      update(target);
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
    pane.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      pane.removeEventListener("scroll", onScroll);
      detach();
    };
  }, [
    documents,
    list,
    table,
    windowed,
    memoryKey,
    order,
    childRowCount,
    visibleColumns,
    showAuthors,
    showBilingualTitles,
  ]);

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
  const rows = new Set(pinned);
  const end = windowed ? Math.min(range.end, last) : last;
  for (let row = windowed ? range.start : 0; row <= end; row++) rows.add(row);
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
