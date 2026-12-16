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
export function useScrollMemoryOn(node: HTMLElement | null, key: string) {
  // Content that grows after mounting (late images, a list still loading) may
  // clamp the first restore; keep the target until it is reached or the
  // reader scrolls.
  const pending = useRef<number | undefined>(undefined);
  // Scroll events land after the commit that changed the key; save them under
  // the key whose position the container now shows.
  const shownKey = useRef(key);

  useLayoutEffect(() => {
    if (!node) return;
    shownKey.current = key;
    const target = scrolls.get(key) ?? 0;
    node.scrollTop = target;
    pending.current = node.scrollTop < target ? target : undefined;
  }, [node, key]);

  useEffect(() => {
    if (!node) return;
    const visible = () => node.isConnected && node.clientHeight > 0;
    const onScroll = () => {
      if (!visible() || pending.current !== undefined) return;
      scrolls.set(shownKey.current, node.scrollTop);
    };
    const release = () => {
      pending.current = undefined;
    };
    // Re-apply each frame while the content may still be growing.
    const deadline = performance.now() + 1500;
    let frame = 0;
    const settle = () => {
      const target = pending.current;
      if (target === undefined) return;
      if (performance.now() > deadline) return release();
      if (visible()) node.scrollTop = target;
      if (node.scrollTop >= target) release();
      else frame = requestAnimationFrame(settle);
    };
    if (pending.current !== undefined) frame = requestAnimationFrame(settle);
    node.addEventListener("scroll", onScroll, { passive: true });
    node.addEventListener("wheel", release, { passive: true });
    node.addEventListener("pointerdown", release);
    node.addEventListener("keydown", release);
    return () => {
      cancelAnimationFrame(frame);
      node.removeEventListener("scroll", onScroll);
      node.removeEventListener("wheel", release);
      node.removeEventListener("pointerdown", release);
      node.removeEventListener("keydown", release);
    };
  }, [node, key]);
}

/** {@link useScrollMemoryOn} for a container that takes the returned ref. */
export function useScrollMemory<E extends HTMLElement>(key: string) {
  const [node, setNode] = useState<E | null>(null);
  useScrollMemoryOn(node, key);
  return setNode;
}
