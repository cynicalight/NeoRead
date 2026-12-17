// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { PDFSpeechButtons } from "./pdf-speech";

it("attaches headphones only to rendered PDF paragraphs and survives a PDF.js page reset", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  host.innerHTML =
    '<div class="page" data-page-number="1" data-painted></div><div class="page" data-page-number="2"></div>';
  const page = host.querySelector<HTMLElement>(".page")!;
  const read = vi.fn();
  const buttons = new PDFSpeechButtons(host, read);
  const block = {
    id: "one",
    label: "text",
    page: 1,
    text: "原文。",
    bounds: { x: 0.2, y: 0.1, width: 0.6, height: 0.1 },
  };
  const blocks = [
    block,
    { ...block, id: "head", label: "header" },
    { ...block, id: "two", page: 2 },
  ];
  await act(async () => buttons.update(blocks, true));
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(read).not.toHaveBeenCalled();
  const previous = page.querySelector("button")!;
  await act(async () => previous.click());
  const anchor = { page: 1, blockId: "one", side: "source" as const };
  expect(read).toHaveBeenCalledExactlyOnceWith(anchor);
  buttons.highlight(blocks, anchor);
  expect(
    page.querySelector<HTMLElement>(".pdf-speech-highlight")?.style.left,
  ).toBe("20%");
  page.replaceChildren();
  await act(async () => buttons.paint(page));
  expect(page.querySelector("button")).not.toBe(previous);
  expect(page.querySelector("button")?.style.top).toBe("10%");
  expect(page.querySelectorAll(".pdf-speech-highlight")).toHaveLength(1);
  await act(async () => buttons.update(blocks, false));
  expect(host.querySelector(".pdf-speech-layer")).toBeNull();
  expect(page.querySelectorAll(".pdf-speech-highlight")).toHaveLength(1);
  buttons.highlight(blocks);
  expect(page.querySelector(".pdf-speech-highlight")).toBeNull();
  vi.unstubAllGlobals();
});
