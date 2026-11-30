import { reducedMotion } from "../motion";

export const blockFocusDuration = 480;
export const blockFocusProgress = (progress: number) =>
  progress * progress * (3 - 2 * progress);

// Scroll the real PDF viewport so PDF.js rendering, selection and anchors stay aligned.
export function animatePDFScroll(
  host: HTMLElement,
  left: number,
  top: number,
  cancelled: () => boolean,
  moved: () => void,
  smooth: boolean | "focus" = true,
): Promise<void> {
  const fromLeft = host.scrollLeft;
  let fromTop = host.scrollTop;
  left = Math.max(0, left);
  top = Math.max(0, top);
  if (host.scrollWidth)
    left = Math.min(left, Math.max(0, host.scrollWidth - host.clientWidth));
  if (host.scrollHeight)
    top = Math.min(top, Math.max(0, host.scrollHeight - host.clientHeight));
  const apply = (progress: number) => {
    host.scrollLeft = fromLeft + (left - fromLeft) * progress;
    host.scrollTop = fromTop + (top - fromTop) * progress;
    moved();
  };
  if (cancelled()) return Promise.resolve();
  if (
    !smooth ||
    reducedMotion() ||
    Math.hypot(left - fromLeft, top - fromTop) < 1
  ) {
    apply(1);
    return Promise.resolve();
  }
  // Gliding across many pages makes PDF.js render each page it passes. Jump
  // to one viewport short of the destination and animate only that stretch.
  const span = host.clientHeight;
  if (span > 0 && Math.abs(top - fromTop) > span * 2) {
    fromTop = top - Math.sign(top - fromTop) * span;
    host.scrollTop = fromTop;
    moved();
  }
  const duration = smooth === "focus" ? blockFocusDuration : 240;
  let started: number | undefined;
  return new Promise((resolve) => {
    const frame = (now: number) => {
      if (cancelled()) {
        resolve();
        return;
      }
      started ??= now;
      const progress = Math.min(1, (now - started) / duration);
      apply(
        smooth === "focus"
          ? blockFocusProgress(progress)
          : 1 - (1 - progress) ** 3,
      );
      if (progress < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}
