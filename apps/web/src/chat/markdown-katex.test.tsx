// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageMarkdown } from "./MessageMarkdown";

// Real KaTeX through MessageMarkdown, unlike the protocol tests that stub the
// formula component.
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("copies inline TeX only on activation and keeps display controls", async () => {
  const writeClipboardText = vi.fn(async () => {});
  vi.stubGlobal("neoreadDesktop", { writeClipboardText });
  await act(async () =>
    root.render(
      <MessageMarkdown content={"式 $x^{2}$。\n\n$$y=1$$"} animated={false} />,
    ),
  );
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(
      host.querySelector(".display [data-block-action=copy-latex]"),
    ).toBeTruthy();
  });
  const inline = host.querySelector<HTMLElement>('[data-tex="x^{2}"]')!;
  expect(inline.querySelector(".block-actions")).toBeNull();
  inline.click();
  for (const key of ["Enter", " "])
    inline.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  const selection = window.getSelection()!;
  selection.selectAllChildren(inline);
  inline.click();
  selection.removeAllRanges();
  expect(writeClipboardText.mock.calls).toEqual([
    ["x^{2}"],
    ["x^{2}"],
    ["x^{2}"],
  ]);
});

it("renders tagged, ordinary and invalid formulas of one note with KaTeX", async () => {
  await act(async () =>
    root.render(
      <MessageMarkdown
        content={[
          "行内 $x \\tag{4}$ 与常规 $w$ 在同一段。",
          "$$F=ma \\tag{2}$$",
          "$$\\tag{1}\\tag{2}$$",
        ].join("\n\n")}
        animated={false}
      />,
    ),
  );
  // The formula component loads lazily.
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelectorAll(".katex, .katex-error")).toHaveLength(4);
  });
  const displays = [...host.querySelectorAll(".katex-display")];
  expect(displays.map((element) => element.textContent)).toEqual([
    expect.stringContaining("(4)"),
    expect.stringContaining("(2)"),
  ]);
  // The ordinary formula stays inline within the paragraph text.
  const paragraph = host.querySelector("p")!;
  expect(paragraph.textContent).toContain("与常规");
  expect(
    paragraph.querySelector(".katex:not(.katex-display .katex)"),
  ).not.toBeNull();
  // Conflicting tags alone keep KaTeX's readable error.
  const errors = [...host.querySelectorAll(".katex-error")];
  expect(errors).toHaveLength(1);
  expect(errors[0]?.getAttribute("title")).toMatch(/tag/i);
});
