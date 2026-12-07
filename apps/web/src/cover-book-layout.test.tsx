// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Processing } from "@neoread/core";
import { CoverProcessing } from "./ProcessingStatus";
vi.mock("@neoread/api", () => ({ api: { process: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

// A book PDF waits for chapter requests, so its translation stays ready.
const book = (bookLayout?: Processing["bookLayout"]): Processing => ({
  documentId: "book",
  phase: "ready",
  status: "complete",
  pagesDone: 0,
  pagesTotal: 0,
  translationsDone: 0,
  translationsTotal: 0,
  detail: "",
  updatedAt: "",
  bookLayout,
});
let root: Root, host: HTMLDivElement;
const render = (job: Processing) =>
  act(() => root.render(<CoverProcessing job={job} onSettings={() => {}} />));
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("shows background layout progress on book covers", () => {
  render(book({ status: "running", pagesDone: 12, pagesTotal: 48 }));
  expect(host.textContent).toContain("识别中");
  expect(host.textContent).toContain("12 / 48 页");
  expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
  render(book({ status: "queued", pagesDone: 0, pagesTotal: 48 }));
  expect(host.textContent).toContain("等待识别");
  render(book({ status: "failed", pagesDone: 12, pagesTotal: 48 }));
  expect(host.textContent).toContain("识别失败");
});

it("fades out once every page is parsed", () => {
  vi.useFakeTimers();
  render(book({ status: "running", pagesDone: 47, pagesTotal: 48 }));
  render(book({ status: "complete", pagesDone: 48, pagesTotal: 48 }));
  expect(host.textContent).toContain("识别完成");
  act(() => vi.advanceTimersByTime(750));
  expect(host.textContent).toBe("");
});

it("stays hidden for books parsed before the library opened", () => {
  render(book({ status: "complete", pagesDone: 48, pagesTotal: 48 }));
  expect(host.textContent).toBe("");
  render(book());
  expect(host.textContent).toBe("");
});

it("shows a re-recognition as parsing, not translating", () => {
  const reparse: Processing = {
    ...book(),
    phase: "translating",
    status: "running",
    pagesDone: 4,
    pagesTotal: 10,
    retranslating: true,
    reparsing: true,
    translating: { status: "running", detail: "正在重新解析全文版面" },
  };
  const paper = (job: Processing) =>
    act(() =>
      root.render(
        <CoverProcessing job={job} learningName="解析" onSettings={() => {}} />,
      ),
    );
  paper(reparse);
  expect(host.textContent).toContain("解析中");
  expect(host.textContent).toContain("40%");
  expect(host.textContent).not.toContain("翻译");
  paper({
    ...reparse,
    status: "queued",
    translating: { status: "queued", detail: "" },
  });
  expect(host.textContent).toContain("等待解析");
});
