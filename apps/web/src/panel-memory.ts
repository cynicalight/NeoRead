import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";

/**
 * Per-session memory for side panels, keyed by document and panel
 * (`${documentId}:${panel}`), so a panel that unmounts or hides when its
 * tab is switched comes back where the reader left it. Nothing is persisted.
 */
const stores: Map<string, unknown>[] = [];

/** A typed slot of panel memory, one value per key (never `undefined`). */
export function panelMemory<T>() {
  const store = new Map<string, T>();
  stores.push(store);
  return store;
}

const scrolls = panelMemory<number>();

/** Forgets every remembered panel; used between tests. */
export function clearPanelMemory() {
  for (const store of stores) store.clear();
}

export const panelKey = (documentId: string, panel: string) =>
  `${documentId}:${panel}`;

/** Local state that survives unmounting, remembered per key. */
export function usePanelState<T>(
  memory: Map<string, T>,
  key: string,
  initial: T,
): [T, (value: T) => void] {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const value = memory.get(key) ?? initial;
  const set = useCallback(
    (next: T) => {
      memory.set(key, next);
      rerender();
    },
    [memory, key],
  );
  return [value, set];
}

/**
 * Remembers a scroll container's `scrollTop` per key and restores it before
 * paint whenever the container mounts, is shown again (an `<Activity>` turning
 * visible) or the key changes. Positions read while the container is hidden
 * (zero height) are ignored, since Chromium resets a scroller under
 * `display: none` to the top.
 */
export function useScrollMemoryOn(
  node: HTMLElement | null,
  key: string,
  /** Whether the container is on screen; pass it when the hook lives outside
   * the `<Activity>` that hides the container. */
  shown = true,
) {
  // Content that grows after mounting (late images, a list still loading) may
  // clamp the first restore; keep the target until it is reached or the
  // reader moves the scroller away from where it was put (wheel, keys or a
  // drag on the ScrollArea's sibling scrollbar alike).
  const pending = useRef<{ target: number; applied: number } | undefined>(
    undefined,
  );
  // Scroll events land after the commit that changed the key; save them under
  // the key whose position the container now shows.
  const shownKey = useRef(key);

  useLayoutEffect(() => {
    if (!node || !shown) return;
    shownKey.current = key;
    const target = scrolls.get(key) ?? 0;
    node.scrollTop = target;
    pending.current =
      node.scrollTop < target ? { target, applied: node.scrollTop } : undefined;
  }, [node, key, shown]);

  useEffect(() => {
    if (!node || !shown) return;
    const visible = () => node.isConnected && node.clientHeight > 0;
    const onScroll = () => {
      if (!visible()) return;
      if (pending.current) {
        if (node.scrollTop === pending.current.applied) return;
        pending.current = undefined;
      }
      scrolls.set(shownKey.current, node.scrollTop);
    };
    // Re-apply each frame while the content may still be growing.
    const deadline = performance.now() + 1500;
    let frame = 0;
    const settle = () => {
      const restore = pending.current;
      if (!restore) return;
      if (performance.now() > deadline || node.scrollTop !== restore.applied) {
        pending.current = undefined;
        return;
      }
      if (visible()) {
        node.scrollTop = restore.target;
        restore.applied = node.scrollTop;
      }
      if (node.scrollTop >= restore.target) pending.current = undefined;
      else frame = requestAnimationFrame(settle);
    };
    if (pending.current) frame = requestAnimationFrame(settle);
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      node.removeEventListener("scroll", onScroll);
    };
  }, [node, key, shown]);
}

/** {@link useScrollMemoryOn} for a container that takes the returned ref. */
export function useScrollMemory<E extends HTMLElement>(key: string) {
  const [node, setNode] = useState<E | null>(null);
  useScrollMemoryOn(node, key);
  return setNode;
}
