const minThumb = 24;

/**
 * Draws a vertical scrollbar over a reading pane whose native one takes no
 * width (see `scrollbars.css`), so the pages reach the pane's right edge and
 * never shift when the thumb appears. The thumb is a sibling placed after the
 * pane: it shows while the pane carries `data-neoread-scrolling`, on hover and
 * while dragged. It is placed from the pane's offsets, so where panes can move
 * without resizing (swapped split panes), make the pane's parent its
 * containing block. `onDragStart` lets callers mark the pane as the one the
 * user is driving, as a press inside it would.
 */
export function installOverlayScrollbar(
  scroller: HTMLElement,
  options: { onDragStart?: () => void } = {},
) {
  const doc = scroller.ownerDocument;
  const track = doc.createElement("div");
  track.className = "neoread-overlay-scrollbar";
  track.setAttribute("aria-hidden", "true");
  const thumb = doc.createElement("div");
  thumb.className = "neoread-overlay-scrollbar-thumb";
  track.append(thumb);
  scroller.after(track);

  let frame = 0;
  let thumbHeight = 0;
  let drag: { pointer: number; y: number; top: number } | undefined;
  const layout = () => {
    frame = 0;
    const { clientHeight, scrollHeight, scrollTop } = scroller;
    const range = scrollHeight - clientHeight;
    if (range < 1 || clientHeight <= minThumb) {
      track.style.display = "none";
      return;
    }
    track.style.display = "";
    // The track shares the pane's containing block, so the pane's offsets
    // place it over the pane's right edge.
    track.style.top = `${scroller.offsetTop + scroller.clientTop}px`;
    track.style.left = `${scroller.offsetLeft + scroller.clientLeft + scroller.clientWidth}px`;
    track.style.height = `${clientHeight}px`;
    thumbHeight = Math.max(
      minThumb,
      (clientHeight * clientHeight) / scrollHeight,
    );
    const top =
      (Math.min(scrollTop, range) / range) * (clientHeight - thumbHeight);
    thumb.style.height = `${thumbHeight}px`;
    thumb.style.transform = `translateY(${top}px)`;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(layout);
  };
  // The scroll range also changes when content grows or reflows inside a
  // pane of the same size (pages load, translations arrive), so watch the
  // pane's children too.
  const resize = new ResizeObserver(schedule);
  resize.observe(scroller);
  for (const child of scroller.children) resize.observe(child);
  const children = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes)
        if (node instanceof Element) resize.observe(node);
      for (const node of record.removedNodes)
        if (node instanceof Element) resize.unobserve(node);
    }
    schedule();
  });
  children.observe(scroller, { childList: true });
  scroller.addEventListener("scroll", schedule, { passive: true });
  // The pane can also move without resizing; refresh before the pointer
  // reaches the thumb.
  scroller.addEventListener("pointerenter", schedule);

  // The thumb can sit inside a split divider's widened hit area, whose
  // document capture listener skips presses that are already handled. Claim
  // them at the window, before the document sees them; this also keeps the
  // press from starting a text selection or moving focus.
  const claim = (event: PointerEvent) => {
    if (event.target === thumb && event.button === 0) event.preventDefault();
  };
  const view = doc.defaultView ?? window;
  view.addEventListener("pointerdown", claim, true);
  const press = (event: PointerEvent) => {
    if (event.button !== 0) return;
    // Measure now, so the drag maps against the current scroll range.
    cancelAnimationFrame(frame);
    layout();
    options.onDragStart?.();
    thumb.setPointerCapture(event.pointerId);
    drag = {
      pointer: event.pointerId,
      y: event.clientY,
      top: scroller.scrollTop,
    };
    track.setAttribute("data-dragging", "");
  };
  const move = (event: PointerEvent) => {
    if (drag?.pointer !== event.pointerId) return;
    const range = scroller.scrollHeight - scroller.clientHeight;
    const travel = scroller.clientHeight - thumbHeight;
    if (travel <= 0) return;
    // Instant even where the pane scrolls smoothly, so the thumb tracks the pointer.
    scroller.scrollTo({
      top: drag.top + ((event.clientY - drag.y) * range) / travel,
      behavior: "instant",
    });
  };
  const release = (event: PointerEvent) => {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    track.removeAttribute("data-dragging");
  };
  thumb.addEventListener("pointerdown", press);
  thumb.addEventListener("pointermove", move);
  thumb.addEventListener("pointerup", release);
  thumb.addEventListener("pointercancel", release);
  thumb.addEventListener("lostpointercapture", release);
  schedule();

  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    children.disconnect();
    scroller.removeEventListener("scroll", schedule);
    scroller.removeEventListener("pointerenter", schedule);
    view.removeEventListener("pointerdown", claim, true);
    track.remove();
  };
}
