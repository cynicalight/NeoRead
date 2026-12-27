import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type {
  EPUBReadingBlock,
  PDFBlock,
  PDFBlockAction,
  ReaderSelection,
  TranslationBlock,
} from "@neoread/core";
import {
  BlockActions,
  blockActionsHold,
  type BlockTool,
} from "../BlockActions";
import { copyText } from "../chat/clipboard";
import { ToolbarAim } from "../toolbar-aim";
import { restoredSource, translatedText } from "./reflow";

type Block = PDFBlock | EPUBReadingBlock;

/**
 * Translation-pane hover, kept out of React state so a hover never re-renders
 * the paragraph list. It marks the hovered paragraph with data-hovered and
 * moves one shared toolbar into it or its enclosing footnote panel.
 * The toolbar renders in its own React root, so React reports a pointer
 * moving onto it as leaving the paragraph: leave handlers check
 * `movesOntoToolbar`, and the toolbar reports its own exits through `onLeave`.
 * Leaving goes through `deferLeave`, so the toolbar stays clickable while the
 * pointer crosses a gap to it, and `aiming` keeps the hover while the pointer
 * crosses the paragraph above on its way to the toolbar.
 */
export class TranslationHover<B extends Block> {
  private host = document.createElement("div");
  private root = createRoot(this.host);
  private block?: B;
  private id?: string;
  private marked?: HTMLElement;
  private leaving?: ReturnType<typeof setTimeout>;
  /** The tool labels last rendered, so a state change re-renders only when needed. */
  private toolKey = "";
  private aim = new ToolbarAim();

  constructor(
    private onAction: (block: B, action: PDFBlockAction) => void,
    onLeave: () => void,
    private tools: (block: B) => BlockTool[] = () => [],
  ) {
    this.host.className = "translation-block-actions";
    this.host.addEventListener("focusin", () => this.stay());
    // The shared toolbar follows all notes in DOM order. Continue Tab at
    // the next note, and Shift+Tab back to the one owning these actions.
    this.host.addEventListener("keydown", (event) => {
      if (event.key !== "Tab" || !this.marked?.matches(".pdf-footnote-text"))
        return;
      const buttons = this.host.querySelectorAll("button:enabled");
      if (event.target !== buttons[event.shiftKey ? 0 : buttons.length - 1])
        return;
      const next = event.shiftKey
        ? this.marked
        : this.marked.nextElementSibling;
      if (next instanceof HTMLElement && next.matches(".pdf-footnote-text")) {
        event.preventDefault();
        next
          .querySelector<HTMLElement>(".pdf-footnote-actions-trigger")
          ?.focus();
      }
    });
    this.host.addEventListener("focusout", (event) => {
      const to = event.relatedTarget;
      if (
        !(to instanceof Node) ||
        (!this.host.contains(to) && !this.marked?.contains(to))
      )
        onLeave();
    });
    this.host.addEventListener("pointerover", () => {
      this.stay();
      this.aim.reset();
    });
    // Back into its own paragraph keeps the hover; anywhere else ends it, and
    // another paragraph's enter then marks that one.
    this.host.addEventListener("pointerout", (event) => {
      const to = event.relatedTarget as Node | null;
      if (!this.host.contains(to) && !this.marked?.contains(to)) onLeave();
    });
  }

  /** Ends the hover after the hold unless the pointer comes back first. */
  deferLeave(leave: () => void) {
    this.aim.pause();
    if (
      this.host.contains(document.activeElement) ||
      this.marked?.querySelector(".pdf-footnote-actions-trigger:focus-visible")
    )
      return;
    this.leaving ??= setTimeout(leave, blockActionsHold);
  }

  /**
   * Whether a pointer over `blockId` keeps the hover where it is because it
   * is heading for another paragraph's toolbar. `settle` then hovers
   * `blockId` once the pointer rests there.
   */
  aiming(
    blockId: string,
    point: { clientX: number; clientY: number },
    settle: () => void,
  ) {
    const toolbar = this.host.isConnected
      ? this.host.querySelector(".block-actions")
      : null;
    if (blockId === this.id) {
      if (toolbar) this.aim.inside(point);
      return false;
    }
    if (!this.aim.heading(toolbar, point, settle)) return false;
    this.stay();
    return true;
  }

  private stay() {
    clearTimeout(this.leaving);
    this.leaving = undefined;
  }

  /** Marks the paragraph of `blockId`; `actions` also shows the toolbar in it. */
  set(
    pane: HTMLElement | null | undefined,
    blockId: string | undefined,
    blocks: readonly B[],
    actions: boolean,
  ) {
    // Any new hover state, including an immediate clear, replaces a pending leave.
    this.stay();
    // Pointer moves repeat the same paragraph; skip the lookup for them.
    const paragraph =
      blockId && blockId === this.id && this.marked?.isConnected
        ? this.marked
        : blockId
          ? (pane?.querySelector<HTMLElement>(
              `section[data-translation-block=${JSON.stringify(blockId)}], .pdf-footnote-text[data-reflow-block=${JSON.stringify(blockId)}]`,
            ) ?? undefined)
          : undefined;
    if (blockId !== this.id) this.aim.reset();
    this.id = blockId;
    if (paragraph !== this.marked) {
      this.marked?.removeAttribute("data-hovered");
      paragraph?.setAttribute("data-hovered", "true");
      this.marked = paragraph;
    }
    if (!actions || !paragraph) {
      this.hideActions();
      return;
    }
    // The viewport clips and masks its children, so float outside it.
    const mount = paragraph.closest(".pdf-footnote-panel") ?? paragraph;
    if (this.host.parentElement === mount && this.block?.id === blockId) return;
    const block = blocks.find((b) => b.id === blockId);
    if (!block) {
      this.hideActions();
      return;
    }
    this.render(block);
    if (this.host.parentElement !== mount) mount.append(this.host);
  }

  private render(block: B) {
    const tools = this.tools(block);
    const key = tools.map((tool) => tool.label).join("\0");
    if (this.block === block && this.toolKey === key) return;
    this.block = block;
    this.toolKey = key;
    this.root.render(
      createElement(BlockActions<B>, { block, onAction: this.onAction, tools }),
    );
  }

  /** Re-renders a shown toolbar after its paragraph's translation changed. */
  refresh() {
    if (this.block && this.host.isConnected) this.render(this.block);
  }

  clear() {
    this.set(undefined, undefined, [], false);
  }

  /** Hides the toolbar but keeps the hovered paragraph marked. */
  hideActions() {
    this.host.remove();
  }

  destroy() {
    this.clear();
    // Unmounting during a React commit warns; the root is ours alone.
    queueMicrotask(() => this.root.unmount());
  }
}

/** Whether a pointerleave moves onto the paragraph toolbar. */
export function movesOntoToolbar(event: { relatedTarget: EventTarget | null }) {
  return (
    event.relatedTarget instanceof Element &&
    !!event.relatedTarget.closest(".translation-block-actions")
  );
}

/** A paragraph's complete translation as a quote anchored to the translation. */
export function blockTranslationQuote(
  block: Block,
  translation?: TranslationBlock,
): ReaderSelection | undefined {
  const text = translatedText(translation);
  if (!translation || !text) return;
  const mark = {
    blockId: block.id,
    sourceHash: translation.sourceHash,
    sentenceIndexes: translation.sentences.map((_, index) => index),
    start: 0,
    end: text.length,
  };
  return {
    text,
    location:
      "location" in block
        ? { ...block.location, translation: mark }
        : {
            type: "pdf",
            page: block.page,
            rects: [block.bounds],
            translation: mark,
          },
  };
}

/**
 * Translation-pane actions: copy gives the translation, ask-AI quotes the
 * source and translation together. Images keep their source actions.
 */
export function translationBlockAction<B extends Block>(
  block: B,
  action: PDFBlockAction,
  translation: TranslationBlock | undefined,
  forward: (
    block: B,
    action: PDFBlockAction,
    translation?: ReaderSelection,
  ) => void,
) {
  if (block.image) {
    forward(block, action);
    return;
  }
  if (action === "copy") {
    // Formulas, references and unfinished paragraphs copy their source.
    void copyText(
      translatedText(translation) || restoredSource(block.text, translation),
    );
    return;
  }
  forward(block, action, blockTranslationQuote(block, translation));
}
