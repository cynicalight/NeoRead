// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { PDFBlock, TranslationBlock } from "@neoread/core";
import { TranslationHover } from "./translation-block-actions";
import { paragraphTools } from "./paragraph-tools";

const bounds = { x: 0, y: 0, width: 1, height: 1 };
const table: PDFBlock = {
  id: "p1-b2",
  page: 1,
  label: "table",
  text: "cells",
  image: "assets/p1-b2.png",
  caption: "Table 2. Results.",
  bounds,
};
const pane = document.createElement("div");
pane.innerHTML = `<section data-translation-block="p1-b2"></section>`;
document.body.append(pane);
afterEach(() => vi.restoreAllMocks());

// The capsule carries the paragraph's own actions, and follows its state
// while the pointer stays on it: a failed table offers a retry, which goes
// away once the conversion is queued.
it("shows and refreshes a paragraph's tools in the hover capsule", async () => {
  const caption: TranslationBlock = {
    blockId: table.id,
    sourceHash: "caption",
    status: "complete",
    sentences: [{ source: "Table 2. Results.", target: "表 2. 结果。" }],
    table: { source: "image", status: "failed", error: "表格识别失败" },
  };
  let translation = caption;
  const convert = vi.fn();
  const hover = new TranslationHover<PDFBlock>(
    () => {},
    () => {},
    (block) =>
      paragraphTools(block, translation).map((tool) => ({
        ...tool,
        run: tool.action === "convert" ? convert : () => {},
      })),
  );
  const label = () =>
    [...pane.querySelectorAll("[data-block-action]")].map((button) =>
      button.getAttribute("aria-label"),
    );
  await act(async () => hover.set(pane, table.id, [table], true));
  expect(label()).toEqual([
    "重试表格",
    "重新翻译此段",
    "批注此图",
    "放大查看原图",
    "复制图片",
    "引用此图",
    "AI 解释此图",
  ]);
  await act(async () =>
    pane.querySelector<HTMLButtonElement>('[aria-label="重试表格"]')!.click(),
  );
  expect(convert).toHaveBeenCalledOnce();
  translation = { ...caption, table: { source: "image", status: "pending" } };
  await act(async () => hover.refresh());
  expect(label()).not.toContain("重试表格");
  hover.destroy();
});
