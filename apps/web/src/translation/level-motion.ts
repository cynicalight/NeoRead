import { reducedMotion } from "../motion";
import { words } from "./reading-levels";

// Each section keeps its PDF block identity even when its contents change.
// Measure only the rows intersecting the reading pane, in document order.
function visible(host: HTMLElement, bounds: DOMRect) {
  const rows = host.querySelector(".level-paper")?.children;
  const result = new Map<HTMLElement, DOMRect>();
  if (!rows) return result;
  let low = 0,
    high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid].getBoundingClientRect().bottom < bounds.top) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < rows.length && result.size < 48; i++) {
    const node = rows[i] as HTMLElement;
    const rect = node.getBoundingClientRect();
    if (rect.top > bounds.bottom) break;
    if (rect.height) result.set(node, rect);
  }
  return result;
}

type WordBox = { text: string; box: DOMRect; font: string; color: string };
// Ranges leave text, selection offsets, citation links and math markup intact.
function wordBoxes(row: HTMLElement, bounds: DOMRect, limit: number) {
  const result: WordBox[] = [];
  if (!words || limit <= 0) return result;
  const body = row.querySelector("[data-level-text]");
  if (!body || body.querySelector("img, .katex, table")) return result;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node.textContent!;
    if (!text.trim() || text.length > 1800) continue;
    const { font, color } = getComputedStyle(node.parentElement!);
    for (const part of words.segment(text)) {
      if (!part.isWordLike) continue;
      range.setStart(node, part.index);
      range.setEnd(node, part.index + part.segment.length);
      const box = range.getBoundingClientRect();
      if (box.top > bounds.bottom) return result;
      if (!box.width || box.bottom < bounds.top) continue;
      result.push({ text: part.segment, box, font, color });
      if (result.length >= limit) return result;
    }
  }
  return result;
}

const playing = new WeakMap<HTMLElement, () => void>();
export function stopLevelMotion(host: HTMLElement) {
  playing.get(host)?.();
}
const motion = { duration: 275, easing: "cubic-bezier(.2,.75,.25,1)" };

// Capture before the synchronous React update, then pin the same paragraph
// and move matching words. A new gesture cancels any in-flight overlay.
export function prepareLevelChange(
  host: HTMLElement,
  focus?: HTMLElement,
  animate = true,
) {
  if (animate) stopLevelMotion(host);
  const bounds = host.getBoundingClientRect();
  const before = visible(host, bounds);
  const y = bounds.top + bounds.height * 0.38;
  const anchor = focus ?? Array.from(before).find(([, r]) => r.bottom > y)?.[0];
  const top = anchor?.getBoundingClientRect().top;
  const moving =
    animate &&
    !!host.animate &&
    !reducedMotion() &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const snapshots = new Map<HTMLElement, { text: string; boxes: WordBox[] }>();
  const start = performance.now();
  let budget = 128;
  if (moving) {
    for (const row of before.keys()) {
      if (budget <= 0 || performance.now() - start > 6) break;
      if (focus && row !== focus) continue;
      const boxes = wordBoxes(row, bounds, budget);
      budget -= boxes.length;
      if (boxes.length)
        snapshots.set(row, {
          text: row.querySelector("[data-level-text]")!.textContent ?? "",
          boxes,
        });
    }
  }
  return () => {
    if (!host.isConnected) return;
    if (
      anchor &&
      top !== undefined &&
      host.contains(anchor) &&
      (focus || host.scrollTop)
    ) {
      const rect = anchor.getBoundingClientRect();
      host.scrollTop += rect.top - Math.max(top, bounds.top + 24 - rect.height);
    }
    if (!moving) return;
    const after = visible(host, bounds);
    const layer = document.createElement("div");
    layer.className = "level-motion";
    layer.ariaHidden = "true";
    layer.inert = true;
    const animations: Animation[] = [];
    const moves: { el: HTMLElement; x: number; y: number }[] = [];
    const scroll = host.scrollTop;
    // When a long document has already spent a frame on layout, use only
    // paragraph transforms. Never create per-word nodes for the document.
    for (const [row, rect] of after) {
      const old = before.get(row);
      const content = row.firstElementChild;
      if (!content) continue;
      const delta = old ? old.top - rect.top : 0;
      const snapshot = snapshots.get(row);
      const from = snapshot?.boxes;
      const changed =
        !!snapshot &&
        snapshot.text !== row.querySelector("[data-level-text]")?.textContent;
      if (changed && from && performance.now() - start < 25) {
        let index = 0;
        for (const next of wordBoxes(row, bounds, 120)) {
          // Preserve word order and never pair a token with another paragraph.
          const i = from.findIndex(
            (w, j) => j >= index && w.text === next.text,
          );
          if (i < 0) continue;
          index = i + 1;
          const { box } = from[i];
          const x = box.left - next.box.left,
            y = box.top - next.box.top;
          const el = document.createElement("span");
          el.textContent = next.text;
          Object.assign(el.style, {
            font: next.font,
            lineHeight: next.box.height + "px",
            color: next.color,
            left: next.box.left - bounds.left + "px",
            top: next.box.top - bounds.top + scroll + "px",
          });
          layer.append(el);
          moves.push({ el, x, y });
        }
      }
      if (
        !old ||
        changed ||
        Math.abs(delta) > 0.5 ||
        old.height !== rect.height
      ) {
        animations.push(
          content.animate(
            [
              {
                transform: "translateY(" + delta + "px)",
                opacity: changed || !old ? 0 : 1,
              },
              { transform: "translateY(0)", opacity: 1 },
            ],
            motion,
          ),
        );
      }
    }
    if (moves.length) host.append(layer);
    for (const { el, x, y } of moves) {
      animations.push(
        el.animate(
          [
            { transform: "translate(" + x + "px," + y + "px)", opacity: 1 },
            { transform: "translate(0,0)", opacity: 0 },
          ],
          motion,
        ),
      );
    }
    const clear = () => {
      playing.delete(host);
      for (const a of animations) a.cancel();
      layer.remove();
    };
    if (animations.length) {
      playing.set(host, clear);
      animations[0].onfinish = clear;
      animations[0].oncancel = () => {
        if (playing.get(host) === clear) clear();
      };
    }
  };
}
