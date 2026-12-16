import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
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
 * paint whenever the panel is shown or the key changes. Positions read while
 * the container is hidden (zero height) are ignored, since Chromium may reset
 * a hidden scroller to the top.
 */
export function useScrollMemory<E extends HTMLElement>(
  key: string,
  shown = true,
) {
  const ref = useRef<E>(null);
  // Content that grows after mounting (late images) may clamp the first
  // restore; keep the target until it is reached or the reader scrolls.
  const pending = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !shown) return;
    const target = scrolls.get(key) ?? 0;
    node.scrollTop = target;
    pending.current = node.scrollTop < target ? target : undefined;
  }, [key, shown]);

  useEffect(() => {
    const node = ref.current;
    if (!node || !shown) return;
    const visible = () => node.isConnected && node.clientHeight > 0;
    const onScroll = () => {
      if (!visible() || pending.current !== undefined) return;
      scrolls.set(key, node.scrollTop);
    };
    const release = () => {
      pending.current = undefined;
    };
    const content = node.firstElementChild;
    const resize =
      content && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const target = pending.current;
            if (target === undefined || !visible()) return;
            node.scrollTop = target;
            if (node.scrollTop >= target) pending.current = undefined;
          })
        : undefined;
    if (content) resize?.observe(content);
    const timer = window.setTimeout(release, 1500);
    node.addEventListener("scroll", onScroll, { passive: true });
    node.addEventListener("wheel", release, { passive: true });
    node.addEventListener("pointerdown", release);
    node.addEventListener("keydown", release);
    return () => {
      window.clearTimeout(timer);
      resize?.disconnect();
      node.removeEventListener("scroll", onScroll);
      node.removeEventListener("wheel", release);
      node.removeEventListener("pointerdown", release);
      node.removeEventListener("keydown", release);
    };
  }, [key, shown]);

  return ref;
}
