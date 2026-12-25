import { useCallback, useEffect, useRef } from "react";
import type { Annotation } from "@neoread/core";
import { api } from "@neoread/api";
import { toast } from "sonner";
import { annotationUndoShortcut } from "../../../packages/neoread-core/src/undo-shortcut";

export function useAnnotationUndo(
  documentId: string,
  onUndone: (annotations: Annotation[]) => void,
  blocked: () => boolean,
  ink = false,
) {
  const live = useRef({ onUndone, blocked, ink });
  live.current = { onUndone, blocked, ink };
  const current = useRef("");
  const undo = useCallback(() => {
    if (live.current.blocked()) return;
    const result = live.current.ink
      ? api.undoAnnotation(documentId, "ink")
      : api.undoAnnotation(documentId);
    void result
      .then((value) => {
        if (current.current === documentId && value.undone)
          live.current.onUndone(value.annotations);
      })
      .catch((error) => {
        if (current.current === documentId)
          toast.error((error as Error).message);
      });
  }, [documentId]);
  useEffect(() => {
    current.current = documentId;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !annotationUndoShortcut(event)) return;
      const target =
        event.target instanceof Element ? event.target : document.activeElement;
      // Let browser/editor history own text edits, including Markdown/chat inputs.
      if (
        target?.closest(
          'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"]',
        )
      )
        return;
      if (live.current.blocked()) return;
      event.preventDefault();
      if (event.repeat) return;
      undo();
    };
    window.addEventListener("keydown", key);
    return () => {
      current.current = "";
      window.removeEventListener("keydown", key);
    };
  }, [documentId, undo]);
  return undo;
}
