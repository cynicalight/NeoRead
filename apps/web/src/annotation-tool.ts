import { create } from "zustand";
import type {
  AnnotationTool,
  AnnotationToolbarPosition,
  ReaderSelection,
} from "@neoread/core";

/**
 * The annotation tool lasts for the app session and is shared by every open
 * document; it is never saved, so a document always reopens ready to select.
 */
export const useAnnotationTool = create<{
  tool: AnnotationTool;
  setTool: (tool: AnnotationTool) => void;
}>((set) => ({
  tool: "select",
  setTool: (tool) => set({ tool }),
}));

export const annotationToolbarPositions: AnnotationToolbarPosition[] = [
  "top",
  "bottom",
  "left",
  "right",
];

export function annotationToolbarPosition(
  value: unknown,
): AnnotationToolbarPosition {
  return annotationToolbarPositions.find((p) => p === value) ?? "top";
}

/** Identifies a selection, so a repeated report of one drag annotates once. */
export function selectionKey(selection: ReaderSelection) {
  return JSON.stringify([
    selection.text,
    selection.location,
    selection.parts?.map((part) => part.location),
  ]);
}

/** Readers may report one finished drag more than once in quick succession. */
export function repeatedSelections(window = 1500) {
  let last: { key: string; at: number } | undefined;
  return (selection: ReaderSelection) => {
    const key = selectionKey(selection);
    const at = Date.now();
    const repeated = last?.key === key && at - last.at < window;
    last = { key, at };
    return repeated;
  };
}

/**
 * Tracks whether the latest input was a pointer or a key. Readers report a
 * selection after the pointer is released, or after each key that extends
 * it; only a finished pointer selection may be annotated on the spot.
 */
export function trackSelectionInput(target: Window = window) {
  const state = { pointer: false };
  const pointer = () => {
    state.pointer = true;
  };
  const key = () => {
    state.pointer = false;
  };
  target.addEventListener("pointerdown", pointer, true);
  target.addEventListener("pointerup", pointer, true);
  target.addEventListener("keydown", key, true);
  return {
    get pointer() {
      return state.pointer;
    },
    dispose() {
      target.removeEventListener("pointerdown", pointer, true);
      target.removeEventListener("pointerup", pointer, true);
      target.removeEventListener("keydown", key, true);
    },
  };
}

/**
 * Keys an active annotation tool answers: Escape returns to selecting, and
 * Enter marks a keyboard selection. Text inputs, dialogs and open popups keep
 * their own keys.
 */
export function annotationToolKey(event: {
  key: string;
  defaultPrevented: boolean;
  isComposing: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
}): "select" | "apply" | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
    return null;
  const target = event.target instanceof Element ? event.target : null;
  if (
    target?.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"], [role="menu"], [role="listbox"]',
    )
  )
    return null;
  if (event.key === "Escape") return "select";
  if (event.key === "Enter" && !target?.closest("button, a, [role='button']"))
    return "apply";
  return null;
}
