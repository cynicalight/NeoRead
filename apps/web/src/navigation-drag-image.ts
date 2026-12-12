import { t } from "./i18n";
import { reducedMotion } from "./motion";

/** Pointer offset into the stack; the gathered rows fly to the same corner. */
const grip = 16;
const flyingLimit = 5;

/**
 * Starts a drag of several entries: a stacked native drag image under the
 * pointer, and copies of the visible source rows flying into it. Returns a
 * cleanup that removes everything still on screen.
 */
export function startNavigationStackDrag(
  transfer: DataTransfer,
  pointer: { x: number; y: number },
  title: string,
  count: number,
  rows: HTMLElement[],
  within: Element,
) {
  const preview = document.createElement("div");
  preview.className = "navigation-drag-stack";
  preview.setAttribute("aria-hidden", "true");
  preview.inert = true;
  // Back layers first so the titled card paints on top.
  for (let depth = Math.min(count, 3) - 1; depth > 0; depth--) {
    const layer = document.createElement("span");
    layer.className = "navigation-drag-layer";
    layer.style.setProperty("--depth", String(depth));
    preview.append(layer);
  }
  const card = document.createElement("span");
  card.className = "navigation-drag-card";
  const label = document.createElement("span");
  label.className = "navigation-drag-title";
  label.textContent = title;
  const badge = document.createElement("span");
  badge.className = "navigation-drag-count";
  badge.textContent = t("{{count}} 项", { count });
  card.append(label, badge);
  preview.append(card);
  document.body.append(preview);
  transfer.setDragImage(preview, grip, grip);
  // The native snapshot is captured after dragstart, before the next paint.
  const frame = requestAnimationFrame(() => preview.remove());
  const gather = gatherRows(rows, within, pointer.x - grip, pointer.y - grip);
  return () => {
    cancelAnimationFrame(frame);
    preview.remove();
    gather?.remove();
  };
}

function gatherRows(
  rows: HTMLElement[],
  within: Element,
  x: number,
  y: number,
) {
  const layer = document.createElement("div");
  if (!layer.animate || reducedMotion()) return;
  // Read all geometry before adding any DOM. Collapsed or scrolled-out rows
  // have no visible origin and only count in the stack badge.
  const view = within.getBoundingClientRect();
  const sources = rows
    .map((row) => ({ row, box: row.getBoundingClientRect() }))
    .filter(
      ({ box }) =>
        box.height > 0 && box.bottom > view.top && box.top < view.bottom,
    )
    .slice(0, flyingLimit);
  if (!sources.length) return;
  layer.className = "navigation-drag-gather";
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  const copies = sources.map(({ row, box }) => {
    const copy = row.cloneNode(true) as HTMLElement;
    copy.style.left = `${box.left}px`;
    copy.style.top = `${box.top}px`;
    copy.style.width = `${box.width}px`;
    copy.style.height = `${box.height}px`;
    layer.append(copy);
    return { copy, box };
  });
  document.body.append(layer);
  const animations = copies.map(({ copy, box }, i) =>
    copy.animate(
      [
        { transform: "translate(0, 0) scale(1)", opacity: 1 },
        { opacity: 1, offset: 0.7 },
        {
          transform: `translate(${x - box.left}px, ${y - box.top}px) scale(0.85)`,
          opacity: 0,
        },
      ],
      {
        duration: 220,
        delay: i * 15,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
        fill: "forwards",
      },
    ),
  );
  void Promise.all(animations.map((animation) => animation.finished))
    .then(() => layer.remove())
    .catch(() => {});
  return layer;
}
