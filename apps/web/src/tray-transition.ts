import { flushSync } from "react-dom";

/** Runs `update` as a view transition in which the library's content tray
 *  and the reader's centre tray morph into each other, in either direction.
 *  The update is applied one frame later, after the browser captures the
 *  current view. Without support or with reduced motion it runs at once. */
export function trayTransition(update: () => void) {
  if (
    typeof document === "undefined" ||
    !document.startViewTransition ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return update();
  const root = document.documentElement;
  root.dataset.trayTransition = "";
  const transition = document.startViewTransition(() => flushSync(update));
  void transition.finished.finally(() => {
    delete root.dataset.trayTransition;
  });
}
