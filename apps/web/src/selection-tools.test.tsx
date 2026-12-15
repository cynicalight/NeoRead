// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { defaultTheme, selectionTools } from "@neoread/core";
import { expect, it, vi } from "vitest";
import { shownSelectionTools, withSelectionTool } from "./selection-tools";
import { SelectionToolsSetting } from "./SelectionToolsSetting";
import { useReaderStore } from "./store";

it("shows every tool by default, including tools added after a save", () => {
  expect([...shownSelectionTools({})]).toEqual([...selectionTools]);
  expect([
    ...shownSelectionTools({ hiddenSelectionTools: ["question"] }),
  ]).not.toContain("question");
  const stored = { hiddenSelectionTools: ["removed-tool", "quote"] } as never;
  expect(shownSelectionTools(stored).size).toBe(selectionTools.length - 1);
});

it("stores only the hidden tools when a tool is toggled", () => {
  const hidden = withSelectionTool({}, "question", false);
  expect(hidden).toEqual(["question"]);
  expect(
    withSelectionTool({ hiddenSelectionTools: hidden }, "question", true),
  ).toEqual([]);
});

it("hides and restores a tool from its settings checkbox", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  useReaderStore.setState({ theme: defaultTheme });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const Setting = () => {
    const theme = useReaderStore((state) => state.theme);
    const setTheme = useReaderStore((state) => state.setTheme);
    return <SelectionToolsSetting theme={theme} setTheme={setTheme} />;
  };
  await act(async () => root.render(<Setting />));
  const boxes = [...host.querySelectorAll('[role="checkbox"]')];
  expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual(
    selectionTools.map(() => "true"),
  );
  const question = () =>
    host.querySelector<HTMLElement>(
      'label[for="selection-tool-question"] [role="checkbox"]',
    )!;
  await act(async () => question().click());
  expect(useReaderStore.getState().theme.hiddenSelectionTools).toEqual([
    "question",
  ]);
  expect(question().getAttribute("aria-checked")).toBe("false");
  await act(async () => question().click());
  expect(useReaderStore.getState().theme.hiddenSelectionTools).toEqual([]);
  await act(async () => root.unmount());
  host.remove();
});
