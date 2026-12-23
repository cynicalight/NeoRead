import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatRow } from "../AssistantPanel";
import type { ChatScroll } from "../useChatScroll";
import { NativeChatMessageRail } from "./NativeChatMessageRail";
import {
  NATIVE_CHAT_RAIL_MAX_TICKS,
  nativeChatRailTickCapacity,
  replyPreview,
  type NativeChatRailItem,
} from "./native-chat-message-rail-items";

export type NativeChatMessageRailState = {
  items: readonly NativeChatRailItem[];
  activeId: string | null;
  focusId: string | null;
  previewId: string | null;
  previewReply: string;
  visible: boolean;
  maxTicks: number;
  onPreview: (id: string | null) => void;
  onFocusItem: (id: string | null) => void;
};

function previewOf(rows: ChatRow[], id: string | null) {
  if (!id) return "";
  const index = rows.findIndex((row) => row.key === id);
  if (index < 0) return "";
  let content = "";
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row) break;
    const { message, pending, stoppedOutput } = row;
    if (message?.role === "user") break;
    const text = pending
      ? pending.content + (pending.draft ?? "")
      : (message?.content ?? stoppedOutput?.content);
    if (text) content = text;
  }
  return content;
}

export function ChatRail({
  rows,
  scroll,
}: {
  rows: ChatRow[];
  scroll: ChatScroll;
}) {
  const { viewportRef, contentRef, jumpTo } = scroll;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [maxTicks, setMaxTicks] = useState(NATIVE_CHAT_RAIL_MAX_TICKS);
  const clicked = useRef<{ node: HTMLElement; offset: number } | null>(null);
  const anchors = useRef<HTMLElement[]>([]);
  const [items, setItems] = useState<NativeChatRailItem[]>([]);
  // Preserve prompt identity and the search index across answer deltas.
  let updated: NativeChatRailItem[] | undefined;
  let index = 0;
  for (const { key, message } of rows) {
    if (message?.role !== "user") continue;
    const current = items[index];
    const hasImages = !!message.attachments?.length;
    if (
      current?.id === key &&
      current.raw === message.content &&
      current.sent === message.createdAt &&
      current.hasImages === hasImages
    ) {
      updated?.push(current);
    } else {
      updated ??= items.slice(0, index);
      updated.push({
        id: key,
        raw: message.content,
        sent: message.createdAt,
        text: message.content.replace(/\s+/g, " ").trim(),
        timestamp: Date.parse(message.createdAt),
        hasImages,
      });
    }
    index++;
  }
  if (updated || index !== items.length)
    setItems(updated ?? items.slice(0, index));
  const content = previewOf(rows, previewId);
  const previewReply = useMemo(() => replyPreview(content), [content]);
  useLayoutEffect(() => {
    const viewport = viewportRef.current,
      list = contentRef.current;
    if (!viewport || !list || !items.length) return;
    const nodes = Array.from(
      list.querySelectorAll<HTMLElement>("[data-prompt-key]"),
    );
    anchors.current = nodes;
    let timer = 0;
    const read = () => {
      timer = 0;
      if (!viewport.clientHeight) return;
      const inset = parseFloat(getComputedStyle(list).paddingTop);
      const top = viewport.getBoundingClientRect().top + inset;
      const pin = clicked.current;
      if (
        pin &&
        pin.node.isConnected &&
        Math.abs(pin.node.getBoundingClientRect().top - top - pin.offset) < 2
      )
        return;
      clicked.current = null;
      let low = 0,
        high = nodes.length;
      if (
        viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <=
        2
      )
        low = high;
      while (low < high) {
        const middle = (low + high) >>> 1;
        const node = nodes[middle];
        if (node && node.getBoundingClientRect().top <= top + 1)
          low = middle + 1;
        else high = middle;
      }
      setActiveId(nodes[Math.max(0, low - 1)]?.dataset.promptKey ?? null);
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(read, 120);
    };
    const observer = new ResizeObserver(() => {
      if (viewport.clientHeight)
        setMaxTicks(
          nativeChatRailTickCapacity(
            viewport.clientHeight -
              parseFloat(getComputedStyle(list).paddingTop),
          ),
        );
      // Streaming resizes must not postpone a pending scroll read.
      if (!timer) schedule();
    });
    observer.observe(viewport);
    observer.observe(list);
    viewport.addEventListener("scroll", schedule, { passive: true });
    read();
    return () => {
      window.clearTimeout(timer);
      viewport.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [items, viewportRef, contentRef]);
  const select = useCallback(
    ({ id }: NativeChatRailItem) => {
      const viewport = viewportRef.current,
        list = contentRef.current;
      const node = anchors.current.find((n) => n.dataset.promptKey === id);
      if (!node || !viewport || !list) return;
      const top =
        viewport.getBoundingClientRect().top +
        parseFloat(getComputedStyle(list).paddingTop);
      jumpTo(viewport.scrollTop + node.getBoundingClientRect().top - top);
      clicked.current = {
        node,
        offset: node.getBoundingClientRect().top - top,
      };
      setActiveId(id);
    },
    [viewportRef, contentRef, jumpTo],
  );
  const rail = useMemo(
    () => ({
      items,
      activeId,
      focusId,
      previewId,
      previewReply,
      visible: items.length > 0,
      maxTicks,
      onPreview: setPreviewId,
      onFocusItem: setFocusId,
    }),
    [items, activeId, focusId, previewId, previewReply, maxTicks],
  );
  return <NativeChatMessageRail rail={rail} onSelect={select} />;
}
