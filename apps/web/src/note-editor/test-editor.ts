import { EditorView } from "@codemirror/view";
import { act } from "react";
import { expect, vi } from "vitest";

/**
 * Test helper: the live-preview editor under `root`, once its chunk has
 * loaded, with a way to type into it as the user would.
 */
export async function noteEditorIn(root: ParentNode = document, label?: string) {
  const selector = label
    ? `.cm-content[aria-label="${label}"]`
    : ".cm-content";
  await act(async () => {
    await vi.waitFor(() => expect(root.querySelector(selector)).not.toBeNull());
  });
  const content = root.querySelector<HTMLElement>(selector);
  const view = content && EditorView.findFromDOM(content);
  if (!content || !view) throw new Error("note editor not mounted");
  return {
    content,
    view,
    value: () => view.state.doc.toString(),
    /** Replaces the whole text as typed input. */
    type: (text: string) =>
      act(async () =>
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          userEvent: "input.type",
        }),
      ),
  };
}
