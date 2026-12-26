import { t } from "./i18n";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type {
  Annotation,
  AnnotationCard,
  ReaderAnnotationTarget,
  ReaderTheme,
  SelectionAnchor,
} from "@neoread/core";
import {
  Check,
  GripVertical,
  MessageSquareText,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";
import { createPortal } from "react-dom";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@neoread/ui/components/context-menu";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
} from "@neoread/ui/components/popover";
import { NoteEditor } from "./NoteEditor";
import { MessageMarkdown } from "./chat/MessageMarkdown";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { activeAnnotation } from "./annotations";
import {
  noteAnchor,
  subscribeNoteAnchors,
  type NoteAnchorElement,
} from "./readers/note-anchors";
import {
  fromUV,
  nearestBlock,
  resolveCardBlock,
  storedCard,
  toUV,
  type CardText,
} from "./readers/card-blocks";

/** Adds or edits a note/question inside the annotation card. */
export interface AnnotationNoteEditor {
  anchor: SelectionAnchor;
  /** Document whose attachments receive pasted images. */
  documentId: string;
  /** The annotation being edited; its always-shown card hides meanwhile. */
  annotationId?: string;
  kind: "note" | "question";
  /** Whether an existing annotation is being edited. */
  editing: boolean;
  /** Text when the editor opened; an emptied note may still be saved. */
  initial: string;
  value: string;
  saving: boolean;
  canAnswer: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onSaveAndAnswer: () => void;
  onClose: () => void;
}

/**
 * Legacy layout from reading settings: card top-left from the end of its
 * annotation on the PDF page, and an optional resized box. Read only, for
 * annotations without a stored card.
 */
export type AnnotationCardLayout = NonNullable<
  ReaderTheme["annotationCardLayouts"]
>[string];
type CardBox = { w: number; h: number };

const anchorKey = (anchor?: SelectionAnchor) =>
  anchor ? `${anchor.x}:${anchor.top}:${anchor.bottom}` : "";

const anchorRect = (anchor: SelectionAnchor) => ({
  getBoundingClientRect: () =>
    new DOMRect(
      anchor.x,
      anchor.top,
      1,
      Math.max(1, anchor.bottom - anchor.top),
    ),
});

// A dropped hover card is kept on screen by shifting, never by flipping sides.
const shiftOnly = {
  side: "shift",
  align: "shift",
  fallbackAxisSide: "none",
} as const;
// Cards pinned to the PDF page stay at their page position, like page content.
const atMarker = {
  side: "none",
  align: "none",
  fallbackAxisSide: "none",
} as const;
// Cards in reflowed text stay above their line; sideways they shift to keep
// inside the pane.
const inPane = {
  side: "none",
  align: "shift",
  fallbackAxisSide: "none",
} as const;
const nearMarker = { ...inPane, side: "flip" } as const;

function CardButton({
  label,
  children,
  variant = "ghost",
  disabled,
  onClick,
  onPointerDown,
  className,
}: {
  label: string;
  children: ReactNode;
  variant?: "ghost" | "default";
  disabled?: boolean;
  onClick?: () => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant={variant}
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            onPointerDown={onPointerDown}
            className={className}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Where a card opens: card units from the live end of its annotation on the
 * PDF page, scrolling with the page, above the annotation's first line, at
 * (u, v) of a paragraph box in reflowed text, above the right edge of its
 * reflowed paragraph, or beside a hovered highlight.
 */
type Placement =
  | { element: NoteAnchorElement; x: number; y: number }
  | { above: NoteAnchorElement }
  | { block: NoteAnchorElement; key: string; u: number; v: number }
  | { topRight: NoteAnchorElement | HTMLElement }
  | { beside: SelectionAnchor };

/**
 * A reflowed card's place in the paragraph it refers to, read live; none
 * when that paragraph is not rendered, so the card opens at its default place.
 */
function inParagraph(pane: HTMLElement, text: CardText): Placement | undefined {
  const box = resolveCardBlock(pane, text);
  if (!box) return;
  return {
    block: { contextElement: box.element, getBoundingClientRect: box.rect },
    key: `${box.blockId}:${box.side}`,
    u: text.u,
    v: text.v,
  };
}

const interactive = (target: EventTarget) =>
  target instanceof Element && !!target.closest("a, button, img");

// Small enough for a one-character note, whose new card is about square.
const MIN_BOX: CardBox = { w: 16, h: 16 };
/** Card units between a card's bottom edge and the line it sits above. */
const CARD_GAP = 5;
// Edges and corners straddle the border so outer-edge presses stay inside the
// handle; its interior drags the card.
const RESIZE_HANDLES = [
  ["n", "inset-x-2 -top-[3px] h-[7px] cursor-ns-resize"],
  ["s", "inset-x-2 -bottom-[3px] h-[7px] cursor-ns-resize"],
  ["e", "inset-y-2 -right-[3px] w-2 cursor-ew-resize"],
  ["w", "inset-y-2 -left-[3px] w-2 cursor-ew-resize"],
  ["nw", "-top-[3px] -left-[3px] size-[11px] cursor-nwse-resize"],
  ["se", "-right-[3px] -bottom-[3px] size-[11px] cursor-nwse-resize"],
  ["ne", "-top-[3px] -right-[3px] size-[11px] cursor-nesw-resize"],
  ["sw", "-bottom-[3px] -left-[3px] size-[11px] cursor-nesw-resize"],
] as const;

/**
 * Notes of one highlight, zoomed with the document. Pressing the interior
 * drags the card, edges resize it, and a double click edits the note under the
 * pointer. A resized card fits its text to the box.
 */
/**
 * Keeps a released drag's translation until the positioner moves to the
 * committed place, then drops it before that frame paints; clearing it first
 * would show the card back at the drag's start until positioning catches up.
 * Returns a function that drops it at once.
 */
function settle(positioner: HTMLElement) {
  const placed = positioner.style.transform;
  let done = false;
  const drop = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    clearTimeout(timer);
    positioner.style.translate = "";
  };
  // Mutation callbacks run right after the positioning commit, before paint.
  const observer = new MutationObserver(() => {
    if (positioner.style.transform !== placed) drop();
  });
  observer.observe(positioner, { attributeFilter: ["style"] });
  // A committed place equal to the old one never changes the transform.
  const timer = setTimeout(drop, 100);
  return drop;
}

function NoteCard({
  id,
  notes,
  place,
  scale,
  size,
  container,
  opacity,
  dismissible,
  keepOpenWithin,
  onEdit,
  onDelete,
  onMoved,
  onHold,
  onInteractionChange,
  onDismiss,
  onPointerEnter,
  onPointerLeave,
}: {
  id?: string;
  notes: Annotation[];
  place: Placement;
  /** CSS px per card unit. */
  scale: number;
  /** Remembered box in card units; otherwise the card fits its text. */
  size?: CardBox;
  /** The PDF page's card layer for pinned cards; the body otherwise. */
  container?: HTMLElement;
  opacity: number;
  /** Hover cards close on outside press; always-shown cards stay. */
  dismissible: boolean;
  /** Presses inside these elements do not dismiss the card. */
  keepOpenWithin?: string;
  onEdit: (annotation: Annotation, card: DOMRect) => void;
  onDelete?: (annotation: Annotation) => void;
  /**
   * A pinned card was dragged or resized: its final viewport rectangle, the
   * new box when resized, and whether it was moved rather than resized. Hover
   * cards keep no layout.
   */
  onMoved?: (rect: DOMRect, box: CardBox | undefined, moved: boolean) => void;
  /** A drag, resize or menu began; hover cards then stay until dismissed. */
  onHold?: () => void;
  onInteractionChange?: (
    kind: CardInteraction,
    active: boolean,
    hit?: Element | null,
  ) => void;
  onDismiss?: () => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const [delta, setDelta] = useState({ x: 0, y: 0 });
  // A dropped hover card stays where it landed.
  const [dropped, setDropped] = useState<{ left: number; top: number }>();
  const [resized, setResized] = useState<CardBox>();
  // Fitting the font restyles the whole note about ten times; rich notes
  // (formulas) make each pass costly, so a held resize keeps the current font
  // and fits once on release.
  const [resizing, setResizing] = useState(false);
  /** The note the open context menu acts on. */
  const [menuNote, setMenuNote] = useState<Annotation>();
  const element = "element" in place ? place : undefined;
  // A new card opens above its annotation's first line, like a hover card.
  const above = "above" in place ? place.above : undefined;
  const pinned = above ?? element?.element;
  // A card in reflowed text sits at its place in a paragraph box, or at its
  // default place until first dragged.
  const block = "block" in place ? place : undefined;
  const topRight = "topRight" in place ? place.topRight : undefined;
  const nearBubble = topRight instanceof HTMLElement;
  const at =
    "beside" in place
      ? place.beside
      : element
        ? { x: element.x, top: element.y, bottom: element.y }
        : { x: 0, top: 0, bottom: 0 };
  // A stored size must not reset a default reflowed card's resize offset.
  const key = topRight
    ? "top-right"
    : block
      ? `block:${block.key}:${block.u}:${block.v}:${size?.w}:${size?.h}`
      : `${anchorKey(at)}:${scale}:${size?.w}:${size?.h}`;
  const [placed, setPlaced] = useState(key);
  if (placed !== key) {
    setPlaced(key);
    setDropped(undefined);
    setResized(undefined);
    setDelta({ x: 0, y: 0 });
  }
  const box = resized ?? size;
  const dragged = useRef(false);
  /** The one pointer a drag or resize follows, and how to finish it. */
  const gesture = useRef<{
    pointerId: number;
    end: (event?: Event) => void;
    cancel: () => void;
  } | null>(null);
  /** Drops the last drag's translation once its place is committed. */
  const settling = useRef<(() => void) | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      gesture.current?.cancel();
      settling.current?.();
    },
    [],
  );
  // The popup mounts after this component, so fit once its content exists.
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const text = notes.map((note) => note.note).join("\n");
  // The largest font whose wrapped text still fits the box.
  useLayoutEffect(() => {
    const element = content;
    if (!element || resizing) return;
    if (!box) {
      element.style.fontSize = "";
      return;
    }
    const fits = (font: number) => {
      element.style.fontSize = `${font}px`;
      return (
        element.scrollHeight <= element.clientHeight &&
        element.scrollWidth <= element.clientWidth
      );
    };
    let low = 6,
      high = 96;
    for (let step = 0; step < 10; step++) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
    element.style.fontSize = `${low}px`;
  }, [content, box?.w, box?.h, text, resizing]);

  const press = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || interactive(event.target)) return;
    // Dragging replaces text selection in the card; editing still allows it.
    event.preventDefault();
    // One pointer at a time: another finger leaves the gesture alone, while a
    // new press of the same pointer means its release went unnoticed.
    if (gesture.current && gesture.current.pointerId !== event.pointerId)
      return;
    gesture.current?.end();
    settling.current?.();
    const controller = new AbortController();
    const { signal } = controller;
    const card = event.currentTarget;
    const handle =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-resize]")
        : null;
    const edge = handle?.dataset.resize || "";
    const pointerId = event.pointerId;
    const trackButtons = (event.buttons & 1) === 1;
    const origin = { x: event.clientX, y: event.clientY };
    // Default reflowed cards add each resize to the last; others start from
    // zero.
    const before = topRight || block ? delta : { x: 0, y: 0 };
    const start = card.getBoundingClientRect();
    const from = { w: start.width / scale, h: start.height / scale };
    let next: CardBox | undefined;
    // A drag only translates the positioner, one frame at a time; the delta
    // is committed on release, so moving the card re-renders nothing.
    const positioner = card.parentElement;
    let offset: { x: number; y: number } | undefined;
    let frame = 0;
    const translate = () => {
      frame = 0;
      if (offset && positioner)
        positioner.style.translate = `${offset.x}px ${offset.y}px`;
    };
    let finished = false;
    dragged.current = false;
    const end = (event?: Event) => {
      if (finished) return;
      finished = true;
      controller.abort();
      if (gesture.current?.end === end) gesture.current = null;
      cancelAnimationFrame(frame);
      if (edge) setResizing(false);
      const captured = handle ?? card;
      if (captured.hasPointerCapture?.(pointerId))
        captured.releasePointerCapture?.(pointerId);
      if (dragged.current) {
        // A drag translates the card; a resize does not.
        const moved = !!offset;
        if (offset) translate();
        const rect = card.getBoundingClientRect();
        if (offset && positioner) {
          settling.current = settle(positioner);
          setDelta({ x: delta.x + offset.x, y: delta.y + offset.y });
        }
        // Pinned, paragraph and default cards keep their delta until the stored
        // card moves their offsets; other cards re-anchor where they landed.
        if (!element && !above && !topRight && !block) {
          setDropped({ left: rect.left, top: rect.top });
          setDelta({ x: 0, y: 0 });
        }
        onMoved?.(rect, next, moved);
      }
      if (onInteractionChange) {
        // The event target may still be the captured handle after an outside release.
        const hit =
          event instanceof MouseEvent
            ? document.elementFromPoint
              ? document.elementFromPoint(event.clientX, event.clientY)
              : event.target
            : null;
        onInteractionChange(
          "gesture",
          false,
          hit instanceof Element ? hit : null,
        );
      }
    };
    gesture.current = {
      pointerId,
      end,
      cancel: () => {
        controller.abort();
        cancelAnimationFrame(frame);
      },
    };
    const release = (pointer: PointerEvent) => {
      if (pointer.pointerId === pointerId) end(pointer);
    };
    // Resize handles need no click disambiguation: capture immediately on the
    // handle so outward drags from the very edge keep the resize cursor and
    // never lose their release event outside the card.
    if (handle) {
      handle.setPointerCapture?.(pointerId);
      handle.addEventListener("lostpointercapture", release, { signal });
    }
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      if (trackButtons && (pointer.buttons & 1) === 0) {
        end(pointer);
        return;
      }
      const x = pointer.clientX - origin.x,
        y = pointer.clientY - origin.y;
      if (!edge) {
        // A press without movement stays a click, so double clicks reach the
        // note under the pointer instead of a captured card.
        if (!dragged.current) {
          if (Math.hypot(x, y) <= 3) return;
          dragged.current = true;
          card.setPointerCapture?.(pointerId);
          card.addEventListener("lostpointercapture", release, { signal });
          onHold?.();
        }
        offset = { x: before.x + x - delta.x, y: before.y + y - delta.y };
        frame ||= requestAnimationFrame(translate);
        return;
      }
      if (!dragged.current) {
        if (x === 0 && y === 0) return;
        dragged.current = true;
        setResizing(true);
        onHold?.();
      }
      let { w, h } = from,
        { left, top } = start;
      if (edge.includes("e")) w = Math.max(MIN_BOX.w, from.w + x / scale);
      if (edge.includes("w")) {
        w = Math.max(MIN_BOX.w, from.w - x / scale);
        left = start.right - w * scale;
      }
      if (edge.includes("s")) h = Math.max(MIN_BOX.h, from.h + y / scale);
      if (edge.includes("n")) {
        h = Math.max(MIN_BOX.h, from.h - y / scale);
        top = start.bottom - h * scale;
      }
      next = { w, h };
      setResized(next);
      // A default reflowed card hangs from its bottom-right corner; a placed
      // one keeps its top-left unless an upper or left edge moves.
      if (block)
        setDelta({
          x: before.x + left - start.left,
          y: before.y + top - start.top,
        });
      else if (topRight)
        setDelta({
          x: before.x + left + w * scale - start.right,
          y: before.y + top + h * scale - start.bottom,
        });
      else if (element) setDelta({ x: left - start.left, y: top - start.top });
      else setDropped({ left, top });
    };
    window.addEventListener("pointermove", move, { capture: true, signal });
    window.addEventListener("pointerup", release, { capture: true, signal });
    window.addEventListener("pointercancel", release, {
      capture: true,
      signal,
    });
    window.addEventListener("blur", end, { signal });
    onInteractionChange?.("gesture", true);
  };
  const click = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    if (event.detail !== 2 || interactive(event.target)) return;
    const id =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-note-id]")?.dataset.noteId
        : undefined;
    const annotation = notes.find((note) => note.id === id);
    if (annotation) onEdit(annotation, popup.current!.getBoundingClientRect());
  };
  const base = dropped
    ? { x: dropped.left, top: dropped.top, bottom: dropped.top }
    : at;

  return (
    <Popover
      open
      onOpenChange={(next, details) => {
        if (next || !dismissible) return;
        const pressed = details.event.target;
        if (
          keepOpenWithin &&
          details.reason === "outside-press" &&
          pressed instanceof Element &&
          pressed.closest(keepOpenWithin)
        )
          return;
        onDismiss?.();
      }}
    >
      <PopoverContent
        id={id}
        ref={popup}
        container={container}
        // Drags move the anchor or its offsets, so positioning and zoom stay
        // in step.
        anchor={
          block
            ? {
                contextElement: block.block.contextElement,
                getBoundingClientRect: () => {
                  const rect = block.block.getBoundingClientRect();
                  return new DOMRect(
                    rect.left + block.u * Math.max(1, rect.width) + delta.x,
                    rect.top + block.v * Math.max(1, rect.height) + delta.y,
                    0,
                    0,
                  );
                },
              }
            : topRight
              ? {
                  contextElement: nearBubble
                    ? topRight
                    : topRight.contextElement,
                  getBoundingClientRect: () => {
                    const rect = topRight.getBoundingClientRect();
                    return new DOMRect(
                      rect.x + delta.x,
                      rect.y + delta.y,
                      rect.width,
                      rect.height,
                    );
                  },
                }
              : element || above
                ? pinned!
                : anchorRect({
                    x: base.x + delta.x,
                    top: base.top + delta.y,
                    bottom: base.bottom + delta.y,
                  })
        }
        // A card pinned beside its page marker keeps that offset; a new one
        // opens above the annotation's first line, like a hover card, and one
        // in reflowed text ends at its paragraph's right edge.
        side={element || dropped ? "right" : block ? "bottom" : "top"}
        align={topRight ? "end" : "start"}
        // A default card moves by its offsets while dragged, as a pinned one
        // does: up is away from its line, along is sideways.
        sideOffset={
          element
            ? element.x * scale + delta.x
            : dropped || block
              ? 0
              : above
                ? CARD_GAP * scale - delta.y
                : CARD_GAP * scale
        }
        alignOffset={
          element ? element.y * scale + delta.y : above ? delta.x : 0
        }
        collisionAvoidance={
          // A shift keeps the card within its anchor's reach, so a dragged
          // default card stays put like a pinned one, which it becomes.
          element || block || (above && (delta.x || delta.y))
            ? atMarker
            : nearBubble
              ? nearMarker
              : above || topRight
                ? // Default cards stay above their line and shift sideways, like
                  // pinned ones; flipping would move them to the block's side
                  // whenever the page is scrolled horizontally.
                  inPane
                : dropped
                  ? shiftOnly
                  : undefined
        }
        initialFocus={false}
        finalFocus={false}
        // `zoom` scales size, text and padding with the document.
        style={{ zoom: scale, opacity, width: box?.w, height: box?.h }}
        // The popup's transition duration would otherwise animate `width`,
        // `height`, `zoom` and position, lagging behind resizes and PDF zoom.
        // Pinned cards mount as their marker scrolls into view; an open
        className={`pointer-events-auto relative cursor-grab px-1 py-0.5 transition-none select-none active:cursor-grabbing ${element || topRight || block ? "data-open:animate-none" : ""} ${box ? "" : "max-h-[min(30rem,80vh)] w-max max-w-[min(18rem,calc(100vw-2rem))]"}`}
        data-annotation-preview=""
        onPointerDown={press}
        onClick={click}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        <PopoverTitle className="sr-only">{t("批注")}</PopoverTitle>
        <ContextMenu
          onOpenChange={(open) => {
            if (open) onHold?.();
            onInteractionChange?.("menu", open);
          }}
        >
          <ContextMenuTrigger
            render={<div ref={setContent} />}
            onContextMenu={(event) => {
              const id =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>("[data-note-id]")?.dataset
                      .noteId
                  : undefined;
              setMenuNote(notes.find((note) => note.id === id) ?? notes[0]);
            }}
            // Safe centering splits leftover width and height evenly yet falls
            // back to the start on overflow, so the fit's scroll checks stay
            // accurate. The single grid column spans the widest note, keeping
            // separators equal.
            className={`min-h-0 min-w-0 flex-1 ${box ? "grid place-content-center-safe overflow-hidden [overflow-wrap:anywhere]" : "overflow-x-hidden overflow-y-auto"}`}
          >
            {notes.map((annotation) => (
              <div
                key={annotation.id}
                data-note-id={annotation.id}
                className="border-b pb-2 last:border-0 last:pb-0"
              >
                <MessageMarkdown
                  content={annotation.note}
                  animated={false}
                  literalHtml
                  noteImages
                />
              </div>
            ))}
          </ContextMenuTrigger>
          {/* The menu portals into the card layer, which passes pointers
              through to the page; take them back like the card does. */}
          <ContextMenuContent
            data-annotation-preview=""
            className="pointer-events-auto"
          >
            <ContextMenuItem
              onClick={() =>
                menuNote &&
                onEdit(menuNote, popup.current!.getBoundingClientRect())
              }
            >
              <Pencil />
              {t("编辑")}
            </ContextMenuItem>
            {onDelete && (
              <ContextMenuItem
                variant="destructive"
                onClick={() => menuNote && onDelete(menuNote)}
              >
                <Trash2 />
                {t("删除")}
              </ContextMenuItem>
            )}
          </ContextMenuContent>
        </ContextMenu>
        {RESIZE_HANDLES.map(([edge, position]) => (
          <div
            key={edge}
            aria-hidden="true"
            data-resize={edge}
            className={`absolute touch-none ${position}`}
          />
        ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Noted annotations whose end the PDF page places near the view, except the
 * one being edited; sources bound the distance, so cards mount before they
 * scroll into view.
 */
function alwaysShown(annotations: Annotation[], editing?: string) {
  return annotations.flatMap((annotation) => {
    if (!annotation.note.trim() || annotation.id === editing) return [];
    const found = noteAnchor(annotation.id);
    return found ? [{ annotation, ...found }] : [];
  });
}

const BUBBLE_SIZE = 24;
const BUBBLE_STEP = BUBBLE_SIZE + 2;
const BUBBLE_SELECTOR = "[data-annotation-bubble]";
type BubblePosition = { left: number; top: number };

function bubblePositions(notes: ReturnType<typeof alwaysShown>) {
  const layers = new Map<
    HTMLElement,
    { rect: DOMRect; positions: BubblePosition[] }
  >();
  const positions = new Map<string, BubblePosition>();
  for (const { annotation, container, textMarker } of notes) {
    const point = textMarker?.point;
    if (!point) continue;
    let layer = layers.get(container);
    if (!layer) {
      layer = { rect: container.getBoundingClientRect(), positions: [] };
      layers.set(container, layer);
    }
    const { rect, positions: used } = layer;
    const right = Math.max(0, rect.width - BUBBLE_SIZE);
    const preferred = Math.max(0, Math.min(right, point.x - rect.left));
    let top = Math.max(0, point.y - rect.top - 6);
    // Try the closest free spot on the line before moving down a row.
    for (;;) {
      const row = used.filter((p) => Math.abs(p.top - top) < BUBBLE_STEP);
      const left = [
        preferred,
        ...row.flatMap((p) => [p.left - BUBBLE_STEP, p.left + BUBBLE_STEP]),
      ]
        .sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))
        .find(
          (x) =>
            x >= 0 &&
            x <= right &&
            row.every((p) => Math.abs(p.left - x) >= BUBBLE_STEP),
        );
      if (left !== undefined) {
        const position = { left, top };
        used.push(position);
        positions.set(annotation.id, position);
        break;
      }
      top = Math.min(...row.map((p) => p.top + BUBBLE_STEP));
    }
  }
  return positions;
}

function AnnotationBubble({
  marker,
  ...props
}: ComponentProps<typeof Button> & {
  marker?: HTMLElement | null;
}) {
  useLayoutEffect(() => {
    marker?.setAttribute("data-replaced-by-bubble", "");
    return () => marker?.removeAttribute("data-replaced-by-bubble");
  }, [marker]);
  return (
    <Button
      size="icon-xs"
      variant="outline"
      className="neoread-annotation-bubble"
      aria-label={t("查看批注")}
      aria-haspopup="dialog"
      {...props}
    >
      <MessageSquareText className="size-3.5" />
    </Button>
  );
}

type CardInteraction = "gesture" | "menu";
type HoverTimer = ReturnType<typeof setTimeout>;

function useBubblePreview(
  positions: ReadonlyMap<string, BubblePosition>,
  editing: boolean,
) {
  const [id, setId] = useState<string>();
  const over = useRef<string>(undefined);
  const latched = useRef(false);
  const held = useRef(new Set<CardInteraction>());
  const opening = useRef<{ id: string; timer: HoverTimer }>(undefined);
  const closing = useRef<HoverTimer>(undefined);

  const cancelOpen = () => {
    clearTimeout(opening.current?.timer);
    opening.current = undefined;
  };
  const show = (next?: string, keepOpen = false) => {
    cancelOpen();
    clearTimeout(closing.current);
    latched.current = keepOpen;
    setId(next);
  };
  useLayoutEffect(() => {
    if (id && (editing || !positions.has(id))) {
      held.current.clear();
      over.current = undefined;
      show();
    }
    if (opening.current && (editing || !positions.has(opening.current.id)))
      cancelOpen();
  }, [id, positions, editing]);
  useLayoutEffect(
    () => () => {
      cancelOpen();
      clearTimeout(closing.current);
    },
    [],
  );

  const closeLater = (noteId: string) => {
    if (
      noteId !== id ||
      over.current === id ||
      latched.current ||
      held.current.size
    )
      return;
    clearTimeout(closing.current);
    closing.current = setTimeout(
      () => setId((current) => (current === noteId ? undefined : current)),
      300,
    );
  };
  return {
    id: id && !editing && positions.has(id) ? id : undefined,
    enter(noteId: string) {
      if (editing) return;
      over.current = noteId;
      cancelOpen();
      if (noteId === id) clearTimeout(closing.current);
      else if (!latched.current && !held.current.size) {
        opening.current = {
          id: noteId,
          timer: setTimeout(() => show(noteId), 100),
        };
      }
    },
    leave(noteId: string) {
      if (over.current === noteId) over.current = undefined;
      if (opening.current?.id === noteId) cancelOpen();
      closeLater(noteId);
    },
    toggle(noteId: string) {
      if (editing || held.current.size) return;
      if (noteId === id && latched.current) show();
      else show(noteId, true);
    },
    dismiss() {
      if (!held.current.size) show();
    },
    reset() {
      held.current.clear();
      over.current = undefined;
      show();
    },
    interact(kind: CardInteraction, active: boolean, inside?: boolean) {
      if (!id) return;
      if (active) {
        held.current.add(kind);
        cancelOpen();
        clearTimeout(closing.current);
      } else {
        held.current.delete(kind);
        if (inside !== undefined) over.current = inside ? id : undefined;
        closeLater(id);
      }
    },
  };
}

// Floating cards preview notes on highlights and edit them in place.
export function AnnotationHoverCard({
  target,
  opened = null,
  annotations,
  editor,
  onEdit,
  onDelete,
  alwaysShow = false,
  opacity = 0.8,
  layouts = {},
  onCard,
}: {
  target: ReaderAnnotationTarget | null;
  /**
   * The clicked annotations: the card of the one the toolbar acts on opens at
   * once and stays until a press outside it or the toolbar, Escape, or a
   * scroll closes it. Each click passes a new target.
   */
  opened?: ReaderAnnotationTarget | null;
  annotations: Annotation[];
  editor?: AnnotationNoteEditor | null;
  onEdit: (annotation: Annotation, anchor: SelectionAnchor) => void;
  /** Removes the annotation a card's menu deletes. */
  onDelete?: (annotation: Annotation) => void;
  /**
   * Show bubbles at noted text, with the existing cards for noted figures.
   */
  alwaysShow?: boolean;
  opacity?: number;
  /**
   * Legacy card layouts from reading settings, read only for annotations
   * without a stored card. Older versions may have stored malformed or extra
   * values.
   */
  layouts?: Record<string, AnnotationCardLayout>;
  /** Stores a dragged or resized card on its annotation. */
  onCard?: (id: string, card: AnnotationCard) => void;
}) {
  const [shown, setShown] = useState<ReaderAnnotationTarget | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inside = useRef(false);
  // A dragged card stays until dismissed, not until pointer leave.
  const pinned = useRef(false);
  const cancel = () => clearTimeout(timer.current);
  // Each click passes a new target, so a closed card stays closed only until
  // the next click, even one on the same spot.
  const openedKey = opened
    ? `${opened.ids.join(",")}@${anchorKey(opened.anchor)}`
    : "";
  const [dismissed, setDismissed] = useState<ReaderAnnotationTarget | null>(
    null,
  );
  const openedRef = useRef(opened);
  useLayoutEffect(() => {
    openedRef.current = opened;
  }, [opened]);
  const close = () => {
    cancel();
    inside.current = false;
    pinned.current = false;
    setShown(null);
  };
  const leave = () => {
    cancel();
    if (pinned.current) return;
    timer.current = setTimeout(() => setShown(null), 600);
  };
  useEffect(() => {
    cancel();
    if (target) {
      timer.current = setTimeout(() => setShown(target), 50);
    } else if (!inside.current) leave();
    return cancel;
  }, [target]);
  useEffect(() => {
    const interrupt = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-annotation-preview]")
      )
        return;
      close();
      setDismissed(openedRef.current);
    };
    window.addEventListener("scroll", interrupt, true);
    window.addEventListener("resize", interrupt);
    return () => {
      cancel();
      window.removeEventListener("scroll", interrupt, true);
      window.removeEventListener("resize", interrupt);
    };
  }, []);
  // Bubbles and pinned cards scroll with the page. Only refresh on scroll
  // when the set near the view changes, unless the reader repainted anchors.
  const [, setFrame] = useState(0);
  const shownIds = useRef("");
  const latest = useRef({ annotations, editing: editor?.annotationId });
  latest.current = { annotations, editing: editor?.annotationId };
  useEffect(() => {
    if (!alwaysShow) return;
    let frame = 0;
    let repainted = false;
    const schedule = (repaint: boolean) => {
      repainted ||= repaint;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (repainted) {
          repainted = false;
          setFrame((n) => n + 1);
          return;
        }
        const { annotations, editing } = latest.current;
        const ids = alwaysShown(annotations, editing)
          .map(({ annotation }) => annotation.id)
          .join(" ");
        if (ids !== shownIds.current) setFrame((n) => n + 1);
      });
    };
    const rerender = () => schedule(true);
    const scrolled = () => schedule(false);
    const unsubscribe = subscribeNoteAnchors(rerender);
    window.addEventListener("scroll", scrolled, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", rerender);
    rerender();
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", rerender);
    };
  }, [alwaysShow]);

  const anchor = editor?.anchor;
  const key = anchorKey(anchor);
  const [placed, setPlaced] = useState(key);
  if (placed !== key) {
    setPlaced(key);
    setOffset({ x: 0, y: 0 });
  }

  // Only well-formed stored values apply; anything else falls back to the
  // default place and size. The annotation's card wins; legacy layouts fill
  // in what it lacks.
  const stored = (annotation: Annotation) => {
    const card = storedCard(annotation.card);
    const layout: unknown = layouts?.[annotation.id];
    const legacy = storedCard(layout);
    return {
      at: card.page ?? storedCard({ page: layout }).page,
      box: card.box ?? legacy.box,
      text: card.text,
    };
  };
  const always = alwaysShow
    ? alwaysShown(annotations, editor?.annotationId)
    : [];
  const bubbleCardId = useId();
  const positions = bubblePositions(always);
  const bubble = useBubblePreview(positions, !!editor);
  shownIds.current = always.map(({ annotation }) => annotation.id).join(" ");
  const covered = new Set(always.map(({ annotation }) => annotation.id));
  const noted = (card: ReaderAnnotationTarget | null) =>
    !editor && card
      ? annotations.filter(
          (a) => card.ids.includes(a.id) && a.note.trim() && !covered.has(a.id),
        )
      : [];
  const clicked = opened && opened !== dismissed ? opened : null;
  const chosen = clicked && activeAnnotation(annotations, clicked.ids);
  const clickedNotes = noted(chosen ? { ...clicked, ids: [chosen.id] } : null);
  // A clicked card replaces hover cards until it closes.
  const notes = clickedNotes.length || bubble.id ? [] : noted(shown);

  // Page offsets are stored in card units so they keep their place on the
  // page across zoom levels. Reflowed text stores the card's place in the
  // nearest visible paragraph, found once on release; resizing a card still
  // at its default place stores only the size. The PDF page and reflowed
  // text keep their own positions on the same annotation.
  const moved = (
    annotation: Annotation,
    rect: DOMRect,
    size: CardBox | undefined,
    dragged: boolean,
  ) => {
    const found = noteAnchor(annotation.id);
    if (!found) return;
    const { box, text } = stored(annotation);
    const kept = size ? { w: Math.round(size.w), h: Math.round(size.h) } : box;
    const card: AnnotationCard = { ...annotation.card, ...kept };
    if (found.topRight) {
      // Only a move picks a paragraph; nothing to store when none is in view
      // and the size is kept.
      const near =
        found.pane && dragged ? nearestBlock(found.pane, rect) : undefined;
      if (dragged && !near && !size) return;
      if (near) card.text = near;
      else if (text && found.pane) {
        // A resize keeps the stored paragraph. An upper or left edge moves the
        // card within it, but only while it is shown at that very paragraph
        // and side: a fallback (other side, or found by order) is temporary
        // and is not written back.
        const box = resolveCardBlock(found.pane, text);
        if (box?.blockId === text.blockId && box.side === text.side) {
          const now = box.rect();
          const was = fromUV(text, now);
          if (
            Math.abs(was.left - rect.left) > 0.5 ||
            Math.abs(was.top - rect.top) > 0.5
          )
            card.text = { ...text, ...toUV(rect, now) };
        }
      }
    } else {
      const unit = (px: number) => Math.round((px / found.scale) * 10) / 10;
      card.page = {
        x: unit(rect.left - found.rect.right),
        y: unit(rect.top - found.rect.top),
      };
    }
    onCard?.(annotation.id, card);
  };
  const edit = (annotation: Annotation, card: DOMRect) => {
    bubble.reset();
    close();
    setDismissed(opened);
    // Editing opens above the annotation's first line, like its hover card;
    // the card's own position is only a fallback (image notes, other panels).
    const start = noteAnchor(annotation.id)?.start?.getBoundingClientRect();
    onEdit(annotation, {
      x: card.left - 13,
      top: start ? start.top : card.top,
      bottom: (start ? start.top : card.top) + 1,
      ...(start && { first: start.top }),
    });
  };

  const drag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const trackButtons = (event.buttons & 1) === 1;
    const start = { x: event.clientX - offset.x, y: event.clientY - offset.y };
    handle.setPointerCapture?.(pointerId);
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
    };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (trackButtons && (next.buttons & 1) === 0) {
        end();
        return;
      }
      setOffset({ x: next.clientX - start.x, y: next.clientY - start.y });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
  };
  const grip = (
    <CardButton
      label={t("拖动")}
      onPointerDown={drag}
      className="cursor-grab touch-none active:cursor-grabbing"
    >
      <GripVertical className="size-3.5" />
    </CardButton>
  );

  const [uploading, setUploading] = useState(false);
  // Saving closes the card; wait until pasted images are in the Markdown.
  const canSave =
    !!editor &&
    !editor.saving &&
    !uploading &&
    (editor.kind === "question"
      ? !!editor.value.trim()
      : !!editor.value.trim() || !!editor.initial.trim());
  const title = editor
    ? editor.kind === "question"
      ? editor.editing
        ? t("编辑问题")
        : t("提问")
      : editor.initial.trim()
        ? t("编辑批注")
        : t("添加批注")
    : t("批注");

  return (
    <>
      {always.map(
        ({
          annotation,
          scale,
          element,
          start,
          topRight,
          pane,
          container,
          textMarker,
        }) => {
          const { id } = annotation;
          const position = positions.get(id);
          const expanded = bubble.id === id;
          const button = expanded
            ? Array.from(
                container.querySelectorAll<HTMLElement>(BUBBLE_SELECTOR),
              ).find((el) => el.dataset.annotationBubble === id)
            : null;
          const showCard = !textMarker || expanded;
          const { at, box, text } = showCard ? stored(annotation) : {};
          const placed = topRight && pane && text && inParagraph(pane, text);
          const above = button ?? topRight;
          return (
            <Fragment key={id}>
              {position &&
                createPortal(
                  <AnnotationBubble
                    marker={textMarker?.element}
                    style={
                      {
                        ...position,
                        "--annotation-color": annotation.color,
                      } as CSSProperties
                    }
                    data-annotation-bubble={id}
                    aria-expanded={expanded}
                    aria-controls={expanded ? bubbleCardId : undefined}
                    onPointerEnter={(event) => {
                      if (event.pointerType !== "touch" && !event.buttons)
                        bubble.enter(id);
                    }}
                    onPointerLeave={() => bubble.leave(id)}
                    onClick={() => bubble.toggle(id)}
                    onKeyDown={(event) => {
                      if (expanded && event.key === "Escape") {
                        event.stopPropagation();
                        bubble.dismiss();
                      }
                    }}
                  />,
                  container,
                )}
              {showCard && (
                <NoteCard
                  id={expanded ? bubbleCardId : undefined}
                  notes={[annotation]}
                  place={
                    placed ||
                    (at && !topRight
                      ? { element, ...at }
                      : above
                        ? { topRight: above }
                        : { above: start ?? element })
                  }
                  scale={scale}
                  size={box}
                  container={container}
                  opacity={opacity}
                  dismissible={expanded}
                  keepOpenWithin={expanded ? BUBBLE_SELECTOR : undefined}
                  onEdit={edit}
                  onDelete={
                    onDelete &&
                    ((note) => {
                      if (expanded) bubble.reset();
                      onDelete(note);
                    })
                  }
                  onMoved={(rect, size, dragged) =>
                    moved(annotation, rect, size, dragged)
                  }
                  onDismiss={expanded ? bubble.dismiss : undefined}
                  onPointerEnter={expanded ? () => bubble.enter(id) : undefined}
                  onPointerLeave={expanded ? () => bubble.leave(id) : undefined}
                  onInteractionChange={
                    expanded
                      ? (kind, active, hit) => {
                          bubble.interact(
                            kind,
                            active,
                            hit === undefined
                              ? undefined
                              : !!hit &&
                                  (button?.contains(hit) === true ||
                                    hit.closest("[data-annotation-preview]")
                                      ?.id === bubbleCardId),
                          );
                        }
                      : undefined
                  }
                />
              )}
            </Fragment>
          );
        },
      )}
      {clicked && clickedNotes.length > 0 && !bubble.id && (
        <NoteCard
          key={`opened:${openedKey}`}
          notes={clickedNotes}
          place={{ beside: clicked.anchor }}
          scale={1}
          opacity={opacity}
          dismissible
          // The annotation toolbar opens with the card and acts on the same
          // annotation.
          keepOpenWithin=".selection-bar"
          onEdit={edit}
          onDelete={onDelete}
          onDismiss={() => setDismissed(opened)}
        />
      )}
      {shown && notes.length > 0 && (
        <NoteCard
          key={shown.ids.join(",")}
          notes={notes}
          place={{ beside: shown.anchor }}
          scale={1}
          opacity={opacity}
          dismissible
          onEdit={edit}
          onDelete={
            onDelete &&
            ((annotation) => {
              close();
              onDelete(annotation);
            })
          }
          onHold={() => {
            pinned.current = true;
            cancel();
          }}
          onDismiss={close}
          onPointerEnter={() => {
            inside.current = true;
            cancel();
          }}
          onPointerLeave={() => {
            inside.current = false;
            leave();
          }}
        />
      )}
      <Popover
        open={!!editor}
        onOpenChange={(next, details) => {
          if (next || !editor || editor.saving) return;
          // A stray click in the page must not discard a typed draft.
          if (
            editor.value !== editor.initial &&
            editor.value.trim() &&
            details.reason !== "escape-key"
          )
            return;
          editor.onClose();
        }}
      >
        {editor && anchor && (
          <PopoverContent
            anchor={
              anchor.first === undefined
                ? anchorRect(anchor)
                : anchorRect({
                    x: anchor.x,
                    top: anchor.first,
                    bottom: anchor.bottom,
                  })
            }
            side="top"
            align="start"
            sideOffset={CARD_GAP}
            initialFocus={false}
            finalFocus={false}
            style={{ translate: `${offset.x}px ${offset.y}px` }}
            className="max-h-[min(30rem,80vh)] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto transition-none"
            data-annotation-preview=""
          >
            <PopoverTitle className="sr-only">{title}</PopoverTitle>
            <div
              onKeyDownCapture={(event) => {
                if (
                  (event.target as Element).closest("[data-note-math-editor]")
                )
                  return;
                if (
                  event.key === "Enter" &&
                  (event.metaKey || event.ctrlKey) &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (canSave) editor.onSave();
                }
              }}
            >
              <NoteEditor
                documentId={editor.documentId}
                body={editor.value}
                disabled={editor.saving}
                ariaLabel={title}
                placeholder={
                  editor.kind === "question"
                    ? t("想弄清楚什么？")
                    : t("批注内容…")
                }
                autoFocus
                className="annotation-markdown-editor"
                diagnosticScope="annotation_note"
                onChange={editor.onChange}
                onUploadingChange={setUploading}
                leading={grip}
                compact
                actions={
                  <>
                    {editor.kind === "question" && !editor.editing && (
                      <CardButton
                        label={t("保存并让 AI 回答")}
                        disabled={!canSave || !editor.canAnswer}
                        onClick={editor.onSaveAndAnswer}
                      >
                        <Sparkles className="size-3.5" />
                      </CardButton>
                    )}
                    <CardButton
                      label={t("保存")}
                      variant="default"
                      className="rounded-full"
                      disabled={!canSave}
                      onClick={editor.onSave}
                    >
                      <Check className="size-3.5" />
                    </CardButton>
                  </>
                }
              />
            </div>
          </PopoverContent>
        )}
      </Popover>
    </>
  );
}
