// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnswerActions, COPIED_HOLD_MS } from "./AnswerActions";

const copyText = vi.hoisted(() => vi.fn(async () => true));
vi.mock("./clipboard", () => ({ copyText }));

let root: Root, host: HTMLDivElement;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  host.className = "chat-message assistant";
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<AnswerActions content="answer" />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  copyText.mockClear();
});
const row = () => host.querySelector<HTMLElement>(".chat-message-actions")!;
const button = () => row().querySelector("button")!;

it("holds the copied check for 3s, then hides until the pointer leaves", async () => {
  await act(async () => button().click());
  expect(copyText).toHaveBeenCalledWith("answer");
  expect(row().hasAttribute("data-copied")).toBe(true);
  expect(button().getAttribute("aria-label")).toBe("已复制");

  await act(async () => vi.advanceTimersByTime(COPIED_HOLD_MS));
  expect(row().hasAttribute("data-copied")).toBe(false);
  expect(row().hasAttribute("data-dismissed")).toBe(true);
  expect(button().getAttribute("aria-label")).toBe("复制回答");

  await act(async () => host.dispatchEvent(new Event("pointerleave")));
  expect(row().hasAttribute("data-dismissed")).toBe(false);
});

it("restarts the hold on a repeated copy", async () => {
  await act(async () => button().click());
  await act(async () => vi.advanceTimersByTime(COPIED_HOLD_MS - 500));
  await act(async () => button().click());
  await act(async () => vi.advanceTimersByTime(COPIED_HOLD_MS - 500));
  expect(row().hasAttribute("data-copied")).toBe(true);
});

it("keeps the copy icon when copying fails", async () => {
  copyText.mockResolvedValueOnce(false);
  await act(async () => button().click());
  expect(row().hasAttribute("data-copied")).toBe(false);
  expect(button().getAttribute("aria-label")).toBe("复制回答");
});

it("shows usage beside the time with Chinese token details", async () => {
  expect(row().textContent).not.toContain("tokens");
  await act(async () =>
    root.render(
      <AnswerActions
        content="answer"
        timestamp={new Date(0)}
        usage={{
          model: "fixture",
          inputTokens: 10000,
          outputTokens: 2372,
          totalTokens: 12372,
          cachedInputTokens: 8150,
          cacheWriteInputTokens: 200,
          elapsedMs: 2345,
        }}
      />,
    ),
  );
  const usage = row().querySelector("time + span")!;
  expect(usage.textContent).toBe("12.4k tokens · 缓存 82%");
  expect(usage.getAttribute("title")).toBe(
    "模型 fixture\n输入 10,000 tokens\n输出 2,372 tokens\n缓存读取 8,150 tokens\n缓存写入 200 tokens\n耗时 2.3 秒",
  );
});
it.each([
  [0, 0, ""],
  [800, 0, ""],
  [800, 810, " · 缓存 100%"],
])(
  "renders small totals and bounds cache percentages (%i, %i)",
  async (input, cached, suffix) => {
    await act(async () =>
      root.render(
        <AnswerActions
          content="answer"
          usage={{
            inputTokens: Number(input),
            outputTokens: 850 - Number(input),
            totalTokens: 850,
            cachedInputTokens: Number(cached),
          }}
        />,
      ),
    );
    expect(row().textContent).toBe("850 tokens" + suffix);
  },
);

it("invokes save-to-note and export-markdown callbacks", async () => {
  const onSaveToNote = vi.fn();
  const onExportMarkdown = vi.fn();
  await act(async () =>
    root.render(
      <AnswerActions
        content="answer"
        onSaveToNote={onSaveToNote}
        noteTargets={[{ id: "paper-1", title: "Paper 1" }]}
        onExportMarkdown={onExportMarkdown}
      />,
    ),
  );
  const saveButton = row().querySelector<HTMLButtonElement>(
    'button[aria-label="保存为论文笔记"]',
  )!;
  const exportButton = row().querySelector<HTMLButtonElement>(
    'button[aria-label="导出带链接 Markdown"]',
  )!;
  await act(async () => saveButton.click());
  await act(async () => exportButton.click());
  expect(onSaveToNote).toHaveBeenCalledWith("paper-1");
  expect(onExportMarkdown).toHaveBeenCalledTimes(1);
});
