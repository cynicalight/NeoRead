import { useLayoutEffect, useRef, type RefObject } from "react";
import { Button } from "@neoread/ui/components/button";
import { useReaderStore } from "../store";
import { dragHorizontally, resizeStep } from "../papers/resize";
import { t } from "../i18n";
import {
  clampQuickChatWidth as clamp,
  quickChatWidth,
  quickChatWidthLimits as limits,
} from "./quick-chat";

/** The quick chat grows leftwards from its bottom-right anchor; the last width
 *  is remembered and double-click restores the default. */
export function QuickChatResizer({
  panel,
}: {
  panel: RefObject<HTMLElement | null>;
}) {
  const saved = useReaderStore((state) => state.theme.quickChatWidth);
  const handle = useRef<HTMLButtonElement>(null);
  const endDrag = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => endDrag.current?.(), []);
  const measure = () => panel.current?.offsetWidth ?? limits.min;
  const resize = (width: number) => {
    const next = clamp(Math.min(window.innerWidth - 32, width));
    panel.current?.style.setProperty("width", `${next}px`);
    handle.current?.setAttribute("aria-valuenow", String(next));
    return next;
  };
  const save = (width: number) =>
    useReaderStore.getState().setTheme({ quickChatWidth: width });
  return (
    <Button
      ref={handle}
      variant="ghost"
      role="separator"
      aria-label={t("调整浮窗宽度")}
      aria-orientation="vertical"
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={quickChatWidth(saved)}
      className="workbench-quick-chat-resizer"
      onPointerDown={(event) => {
        endDrag.current?.();
        const start = measure();
        let width = start;
        endDrag.current = dragHorizontally(
          event,
          (dx) => {
            width = resize(start - dx);
          },
          () => {
            endDrag.current = undefined;
            if (width !== start) save(width);
          },
        );
      }}
      onDoubleClick={() =>
        useReaderStore.getState().setTheme({ quickChatWidth: undefined })
      }
      onKeyDown={(event) => {
        const width = measure();
        const next =
          event.key === "ArrowLeft"
            ? width + resizeStep
            : event.key === "ArrowRight"
              ? width - resizeStep
              : event.key === "Home"
                ? limits.min
                : event.key === "End"
                  ? limits.max
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        save(resize(next));
      }}
    />
  );
}
