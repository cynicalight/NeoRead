import { useEffect, useState, type RefObject } from "react";

function scrollPane(event: MouseEvent) {
  const target = event.target;
  if (
    event.button !== 1 ||
    !(target instanceof Element) ||
    target.closest(
      'button, a, input, textarea, select, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="textbox"], [role="dialog"]',
    )
  )
    return;
  const pane = target.closest<HTMLElement>(
    ".pdf-container, .translation-document",
  );
  if (
    pane &&
    (pane.scrollHeight > pane.clientHeight ||
      pane.scrollWidth > pane.clientWidth)
  )
    return pane;
}

function speed(distance: number) {
  return (
    Math.sign(distance) * Math.min(2, Math.max(0, Math.abs(distance) - 8) / 100)
  );
}

export function usePDFMiddleScroll(
  root: RefObject<HTMLElement | null>,
  documentId: string | undefined,
  mode: string,
  reflow: boolean,
) {
  const [origin, setOrigin] = useState<{ left: number; top: number }>();
  useEffect(() => {
    const reader = root.current;
    if (!reader || !documentId) return;
    let session: AbortController | undefined;
    let frame = 0;
    const stop = () => {
      session?.abort();
      session = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
      setOrigin(undefined);
    };
    const start = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const pane = scrollPane(event);
      if (!pane) return;
      // The pane's pointerdown capture already made it the sync leader.
      event.preventDefault();
      const { clientX: left, clientY: top } = event;
      setOrigin({ left, top });
      let vx = 0,
        vy = 0,
        last = 0,
        dx = 0,
        dy = 0;
      const tick = (now: number) => {
        const elapsed = Math.min(50, Math.max(0, now - last));
        last = now;
        // Retain subpixel movement at low speeds on integer scroll surfaces.
        dx += vx * elapsed;
        dy += vy * elapsed;
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)
          pane.scrollBy({
            left: Math.trunc(dx),
            top: Math.trunc(dy),
            behavior: "instant",
          });
        dx %= 1;
        dy %= 1;
        frame = requestAnimationFrame(tick);
      };
      session = new AbortController();
      const options = { capture: true, signal: session.signal };
      window.addEventListener(
        "mousemove",
        (move) => {
          vx =
            pane.scrollWidth > pane.clientWidth
              ? speed(move.clientX - left)
              : 0;
          vy =
            pane.scrollHeight > pane.clientHeight
              ? speed(move.clientY - top)
              : 0;
          if (!vx && !vy) {
            cancelAnimationFrame(frame);
            frame = 0;
          } else if (!frame) {
            last = performance.now();
            frame = requestAnimationFrame(tick);
          }
        },
        options,
      );
      window.addEventListener(
        "mousedown",
        (press) => {
          if (
            press.target instanceof Node &&
            reader.contains(press.target) &&
            scrollPane(press)
          )
            press.preventDefault();
          stop();
        },
        options,
      );
      window.addEventListener(
        "keydown",
        (key) => {
          if (key.key === "Escape") stop();
        },
        options,
      );
      window.addEventListener("wheel", stop, { ...options, passive: true });
      window.addEventListener("blur", stop, { signal: session.signal });
    };
    const auxiliary = (event: MouseEvent) => {
      if (scrollPane(event)) event.preventDefault();
    };
    reader.addEventListener("mousedown", start, true);
    reader.addEventListener("auxclick", auxiliary, true);
    return () => {
      reader.removeEventListener("mousedown", start, true);
      reader.removeEventListener("auxclick", auxiliary, true);
      if (session) stop();
    };
  }, [root, documentId, mode, reflow]);
  return origin;
}
