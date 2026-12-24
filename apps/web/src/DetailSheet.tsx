import { t } from "./i18n";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Sheet, SheetContent } from "@neoread/ui/components/sheet";
import {
  clampDetailWidth,
  detailWidthRange,
  dragHorizontally,
  resizeStep,
} from "./papers/resize";

/**
 * How long a lone click waits before changing the detail sheet. A second
 * click inside it makes a double click, which opens the item instead.
 */
export const doubleClickWindow = 300;

/**
 * Holds a click's detail change until it cannot become a double click, like
 * Finder and Drive: the item highlights at once, the sheet follows only for a
 * single click, so double-clicking opens without the sheet flashing first.
 * A later key press or selection change (`current`) overrides the held click.
 */
export function useClickIntent(current: string | null | undefined) {
  const [pending, setPending] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    setPending(null);
  }, []);
  useEffect(cancel, [current, cancel]);
  useEffect(() => {
    if (!pending) return;
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [pending, cancel]);
  const defer = useCallback((id: string, run: () => void) => {
    window.clearTimeout(timer.current);
    // A still-visible sheet can reverse its exit like an in-place switch.
    if (
      document.querySelector("[data-neoread-library-detail][data-ending-style]")
    ) {
      setPending(null);
      run();
      return;
    }
    setPending(id);
    timer.current = window.setTimeout(() => {
      setPending(null);
      run();
    }, doubleClickWindow);
  }, []);
  return { pending, defer, cancel };
}

/**
 * Dock beside the list when there is room. The non-modal sheet keeps the
 * list interactive in both docked and floating layouts.
 */
export function DetailSheet({
  open,
  onClose,
  container,
  label,
  width,
  saveWidth,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Library body used to locate the active tray group. */
  container: HTMLElement | null;
  label: string;
  width?: number;
  saveWidth: (width: number) => void;
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<number>();
  // The closing animation keeps showing the item that was open.
  const shown = useRef<ReactNode>(null);
  if (open) shown.current = children;
  const current = draft ?? width;
  const resize = (e: ReactPointerEvent<HTMLElement>) => {
    const start =
      e.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
    let next: number | undefined;
    dragHorizontally(
      e,
      // The sheet sits on the right: dragging left widens it.
      (dx) => setDraft((next = clampDetailWidth(start - dx))),
      () => {
        if (next !== undefined) saveWidth(next);
        setDraft(undefined);
      },
    );
  };
  const nudge = (e: ReactKeyboardEvent<HTMLElement>) => {
    const dx = { ArrowLeft: resizeStep, ArrowRight: -resizeStep }[e.key];
    if (!dx) return;
    e.preventDefault();
    const start =
      e.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
    saveWidth(clampDetailWidth(start + dx));
  };
  if (!container) return null;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      modal={false}
      disablePointerDismissal
    >
      <SheetContent
        container={
          container.closest<HTMLElement>(".library-trays") ?? container
        }
        showOverlay={false}
        // Focus stays in the list so arrow keys keep moving between items.
        initialFocus={false}
        finalFocus={false}
        aria-label={label}
        data-neoread-library-detail=""
        className="detail-sheet"
        style={
          current
            ? ({ "--paper-detail-width": `${current}px` } as CSSProperties)
            : undefined
        }
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("调整{{label}}宽度", { label })}
          aria-valuemin={detailWidthRange.min}
          aria-valuemax={detailWidthRange.max}
          aria-valuenow={current}
          tabIndex={0}
          className="paper-detail-resizer"
          onPointerDown={resize}
          onKeyDown={nudge}
        />
        {shown.current}
      </SheetContent>
    </Sheet>
  );
}
