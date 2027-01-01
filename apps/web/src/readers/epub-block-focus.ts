import { reducedMotion } from "../motion";
import { DeferredBlockFocus } from "./deferred-block-focus";
import {
  clearDoubleClickSelection,
  ImageDoubleClick,
} from "./image-double-click";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { EPUBReadingBlock, PDFBlockAction } from "@neoread/core";
import {
  BlockActions,
  blockActionsHold,
  type BlockTool,
} from "../BlockActions";
import { ToolbarAim } from "../toolbar-aim";

// EPUB paragraphs are already DOM blocks: hover, counterpart and focus boxes
// follow the rendered element (or the text runs of a mixed container) instead
// of a parsed page layout, matching the PDF block interaction. Reflowed text
// marks each paragraph's parts (source text and translation) with
// data-reflow-block, so one box covers the whole bilingual paragraph.

const blockSelector = "[data-epub-run], [data-epub-block], [data-reflow-block]";
// Includes the toolbar's padding, which bridges the gap above the block.
const blockActionTarget = "[data-block-action], .block-actions";
const controlTarget =
  "a, button, input, select, textarea, [role=button], [contenteditable=true]";
// Breathing room around the text, like the margin of a parsed PDF block.
const padX = 8,
  padY = 4;

export function epubBlockId(target: EventTarget | null) {
  const element =
    target instanceof Element
      ? target.closest<HTMLElement>(blockSelector)
      : null;
  return (
    element?.dataset.epubRun ??
    element?.dataset.epubBlock ??
    element?.dataset.reflowBlock
  );
}

/** Viewport rect covering every rendered part of a block. */
export function epubBlockRect(container: HTMLElement, id: string) {
  const value = JSON.stringify(id);
  let top = Infinity,
    left = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const node of container.querySelectorAll<HTMLElement>(
    `[data-epub-block=${value}], [data-epub-run=${value}], [data-reflow-block=${value}]`,
  )) {
    const r = node.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    top = Math.min(top, r.top);
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  if (top === Infinity) return;
  return {
    top: top - padY,
    left: left - padX,
    width: right - left + padX * 2,
    height: bottom - top + padY * 2,
  };
}

type OverlayBlock = { id: string; image?: string };

export class EPUBBlockOverlay<Block extends OverlayBlock = EPUBReadingBlock> {
  private hover = this.box("neoread-block-hover");
  private linked = this.box("neoread-block-hover neoread-block-counterpart");
  private focusBox = this.box("neoread-block-hover neoread-block-focus");
  private hovered?: string;
  private leaving?: ReturnType<typeof setTimeout>;
  private actions: Root;
  private actionsFor?: string;
  private linkedId: string | null = null;
  private focusId: string | null = null;
  private pressed?: { id: string; x: number; y: number };
  private pendingFocus = new DeferredBlockFocus();
  private imageClicks = new ImageDoubleClick();
  private operation = 0;
  private abort = new AbortController();
  private fade?: Animation;
  private aim = new ToolbarAim();

  constructor(
    private container: HTMLElement,
    private onHover: (id: string | null) => void,
    private onFocus: (id: string) => void,
    private blocks: () => Block[] = () => [],
    private onAction: (block: Block, action: PDFBlockAction) => void = () => {},
    private tools: (block: Block) => BlockTool[] = () => [],
    // In folded documents only a rendered image owns block actions.
    private imageSelector?: string,
  ) {
    this.actions = createRoot(this.hover);
    this.focusBox.addEventListener("animationend", () => {
      if (!this.focusId) this.focusBox.remove();
    });
    const signal = this.abort.signal;
    container.addEventListener("pointermove", this.move, { signal });
    container.addEventListener("pointerleave", this.leave, { signal });
    container.addEventListener("pointerdown", this.press, { signal });
    container.addEventListener("scroll", this.clear, {
      passive: true,
      signal,
    });
    // Wheel, touchpad and keyboard scrolling interrupt a focus movement.
    for (const name of ["wheel", "keydown"])
      container.addEventListener(name, () => this.cancel(), {
        passive: true,
        signal,
      });
  }

  private box(className: string) {
    const element = document.createElement("div");
    element.className = className;
    element.setAttribute("aria-hidden", "true");
    element.dataset.blockKind = "text";
    return element;
  }

  private place(element: HTMLElement, id: string) {
    const rect = epubBlockRect(this.container, id);
    if (!rect) {
      element.remove();
      return false;
    }
    const view = this.container.getBoundingClientRect();
    Object.assign(element.style, {
      top: `${rect.top - view.top + this.container.scrollTop}px`,
      left: `${rect.left - view.left + this.container.scrollLeft}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    element.dataset.blockId = id;
    element.dataset.blockKind =
      this.container.querySelector(
        `img[data-epub-block=${JSON.stringify(id)}]`,
      ) || this.blocks().find((b) => b.id === id)?.image
        ? "image"
        : "text";
    if (element === this.hover) {
      this.fade?.cancel();
      this.fade = undefined;
      element.inert = false;
    }
    if (element.parentElement !== this.container)
      this.container.append(element);
    return true;
  }

  /**
   * The block under the pointer. As with PDF block bounds, the padded box
   * around the hovered block still counts, so the pointer can cross its margin
   * to the toolbar above it.
   */
  private blockAt(event: MouseEvent) {
    if (this.imageSelector)
      return event.target instanceof Element &&
        event.target.matches(this.imageSelector)
        ? epubBlockId(event.target)
        : undefined;
    const id = epubBlockId(event.target);
    if (id) return id;
    const current = this.hovered ?? this.pressed?.id;
    const rect = current && epubBlockRect(this.container, current);
    if (
      rect &&
      event.clientX >= rect.left &&
      event.clientX <= rect.left + rect.width &&
      event.clientY >= rect.top &&
      event.clientY <= rect.top + rect.height
    )
      return current;
  }

  private move = (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    // Scrollable PDF notes own their toolbar outside the clipped viewport.
    if (target?.closest(".pdf-footnote-panel")) {
      if (this.hovered) this.clear();
      return;
    }
    if (target?.closest(blockActionTarget)) {
      clearTimeout(this.leaving);
      this.leaving = undefined;
      this.aim.reset();
      return;
    }
    if (event.buttons || window.getSelection()?.toString().trim()) {
      this.clear();
      return;
    }
    const id = this.blockAt(event);
    const toolbar =
      this.hover.isConnected && !this.fade
        ? this.hover.querySelector(".block-actions")
        : null;
    if (id && id === this.hovered) {
      if (toolbar) this.aim.inside(event);
    } else if (this.aim.heading(toolbar, event, () => this.move(event))) {
      clearTimeout(this.leaving);
      this.leaving = undefined;
      return;
    }
    if (!id) {
      this.leave();
      return;
    }
    clearTimeout(this.leaving);
    this.leaving = undefined;
    if (id !== this.focusId) {
      this.place(this.hover, id);
      this.showActions(id);
    } else this.hover.remove();
    if (this.hovered !== id) {
      this.hovered = id;
      this.onHover(id);
    }
  };

  private showActions(id: string) {
    const block = this.blocks().find((b) => b.id === id);
    const tools = block ? this.tools(block) : [];
    const key = `${block?.id}\0${tools.map((tool) => tool.label).join("\0")}`;
    if (this.actionsFor === key) return;
    this.actionsFor = key;
    this.actions.render(
      block
        ? createElement(BlockActions<Block>, {
            block,
            onAction: this.onAction,
            tools,
          })
        : null,
    );
  }

  /** Re-renders the shown actions after the hovered block's state changed. */
  refresh() {
    if (this.hovered && this.hover.isConnected) this.showActions(this.hovered);
  }

  // Fade out like the PDF hover box; scrolling removes it at once.
  private hideHover(immediate: boolean) {
    const box = this.hover;
    if (!box.parentElement || this.fade) return;
    if (immediate || !box.animate || reducedMotion()) {
      box.remove();
      return;
    }
    box.inert = true;
    const fade = box.animate(
      [{ opacity: getComputedStyle(box).opacity }, { opacity: 0 }],
      { duration: 160, easing: "ease-out", fill: "forwards" },
    );
    this.fade = fade;
    void fade.finished
      .then(() => {
        if (this.fade !== fade) return;
        box.remove();
        this.fade = undefined;
        fade.cancel();
      })
      .catch(() => {});
  }

  // Keep the toolbar clickable while the pointer crosses a gap to it.
  private leave = () => {
    this.aim.reset();
    this.leaving ??= setTimeout(() => this.dismiss(false), blockActionsHold);
  };
  private clear = () => {
    this.pendingFocus.cancel();
    this.dismiss(true);
  };
  private dismiss(immediate: boolean) {
    clearTimeout(this.leaving);
    this.leaving = undefined;
    this.aim.reset();
    this.hideHover(immediate);
    if (this.hovered) {
      this.hovered = undefined;
      this.onHover(null);
    }
  }

  private press = (event: PointerEvent) => {
    this.pendingFocus.cancel();
    this.cancel();
    this.pressed = undefined;
    if ((event.target as Element | null)?.closest(blockActionTarget)) return;
    const id = event.button === 0 ? this.blockAt(event) : undefined;
    if (id) this.pressed = { id, x: event.clientX, y: event.clientY };
  };

  /** A plain click on a block, after links and annotations declined it. */
  click(event: MouseEvent) {
    const pressed = this.pressed;
    this.pressed = undefined;
    const plain =
      !!pressed &&
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <= 5 &&
      this.blockAt(event) === pressed.id;
    if (this.imageSelector && !plain) {
      this.clear();
      this.claim();
      return;
    }
    const control =
      event.target instanceof Element && !!event.target.closest(controlTarget);
    const opened = control
      ? this.imageClicks.cancel()
      : this.imageClicks.click(
          event,
          plain ? this.image(pressed.id) : undefined,
        );
    const image = opened && this.blocks().find((b) => b.id === opened);
    if (image) {
      this.pendingFocus.cancel();
      clearDoubleClickSelection();
      this.onAction(image, "preview");
      return;
    }
    if (
      this.imageSelector ||
      !pressed ||
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5 ||
      window.getSelection()?.toString().trim() ||
      control ||
      this.blockAt(event) !== pressed.id
    )
      return;
    this.pendingFocus.schedule(event.detail, () => {
      this.clear();
      this.onFocus(pressed.id);
    });
  }

  private image(id: string) {
    return this.blocks().find((b) => b.id === id)?.image ? id : undefined;
  }

  setLinkedBlock(id: string | null) {
    this.linkedId = id;
    if (!id || id === this.focusId || !this.place(this.linked, id))
      this.linked.remove();
  }

  /**
   * Smoothly center the block, or align a block taller than the viewport to
   * its top. The box shows while moving and fades once the block arrives.
   */
  async focus(id: string) {
    if (!epubBlockRect(this.container, id)) return false;
    const operation = ++this.operation;
    this.focusId = id;
    delete this.focusBox.dataset.fading;
    this.hover.remove();
    this.linked.remove();
    const target = () => {
      const rect = epubBlockRect(this.container, id);
      if (!rect) return;
      const view = this.container.getBoundingClientRect();
      const offset = Math.max(
        Math.min(padY * 4, this.container.clientHeight / 2),
        (this.container.clientHeight - rect.height) / 2,
      );
      return { current: rect.top - view.top, wanted: offset };
    };
    const start = target();
    if (!start) return false;
    const from = start.current;
    const reduced = reducedMotion();
    let started: number | undefined;
    await new Promise<void>((resolve) => {
      const frame = (now: number) => {
        if (operation !== this.operation) {
          resolve();
          return;
        }
        started ??= now;
        const progress = reduced ? 1 : Math.min(1, (now - started) / 240);
        const ease = 1 - (1 - progress) ** 3;
        // Measure every frame: chapters loading above may shift the block.
        const position = target();
        if (position) {
          const max = Math.max(
            0,
            this.container.scrollHeight - this.container.clientHeight,
          );
          this.container.scrollTop = Math.min(
            max,
            Math.max(
              0,
              this.container.scrollTop +
                position.current -
                (from + (position.wanted - from) * ease),
            ),
          );
          if (!reduced) this.place(this.focusBox, id);
        }
        if (progress < 1) requestAnimationFrame(frame);
        else resolve();
      };
      requestAnimationFrame(frame);
    });
    if (operation !== this.operation) return false;
    this.release();
    return true;
  }

  private release() {
    this.focusId = null;
    if (reducedMotion() || !this.focusBox.parentElement) this.focusBox.remove();
    else this.focusBox.dataset.fading = "";
    if (this.linkedId) this.setLinkedBlock(this.linkedId);
  }

  /** A click the reader handled before the overlay ends a pending double-click. */
  claim() {
    this.imageClicks.cancel();
  }

  cancel() {
    this.pendingFocus.cancel();
    if (!this.focusId) return;
    this.operation++;
    this.release();
  }

  destroy() {
    this.pendingFocus.cancel();
    clearTimeout(this.leaving);
    this.aim.reset();
    this.operation++;
    this.abort.abort();
    this.actions.unmount();
    this.fade?.cancel();
    this.hover.remove();
    this.linked.remove();
    this.focusBox.remove();
  }
}
