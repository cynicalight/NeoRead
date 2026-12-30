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

it("separates cache reads and writes from input and keeps exact counts available", async () => {
  await act(async () =>
    root.render(
      <AnswerActions
        content="answer"
        timestamp={new Date(2026, 11, 14, 12, 30)}
        usage={{
          inputTokens: 535165,
          outputTokens: 161,
          totalTokens: 535326,
          cachedInputTokens: 534000,
          cacheWriteInputTokens: 1000,
          reasoningOutputTokens: 40,
        }}
      />,
    ),
  );
  const counts = row().querySelector<HTMLElement>('[role="img"]')!;
  expect(Array.from(counts.children, (item) => item.textContent)).toEqual([
    "165",
    "161",
    "535K",
  ]);
  expect(counts.title).toBe(
    "非缓存输入 165 · 输出 161 · 缓存读取 534,000 · 缓存写入 1,000 · 535,326 tokens",
  );
  expect(counts.getAttribute("aria-label")).toBe(counts.title);
});

it.each([
  [0, null, "100", "0"],
  [100, 0, "0", "100"],
  [null, 0, "—", "—"],
  [101, null, "—", "—"],
  [95, 10, "—", "—"],
] as const)(
  "distinguishes known and unavailable cache counts (read %s, write %s)",
  async (cachedInputTokens, cacheWriteInputTokens, input, cached) => {
    await act(async () =>
      root.render(
        <AnswerActions
          content="answer"
          usage={{
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
            cachedInputTokens,
            cacheWriteInputTokens,
            reasoningOutputTokens: null,
          }}
        />,
      ),
    );
    const counts = row().querySelector<HTMLElement>('[role="img"]')!;
    expect(Array.from(counts.children, (item) => item.textContent)).toEqual([
      input,
      "50",
      cached,
    ]);
    if (input === "—") expect(counts.title).toContain("总输入 100");
  },
);

it("shows a temporary check after appending to paper note and stays unchanged on failure", async () => {
  const onClick = vi.fn(async () => true);
  await act(async () =>
    root.render(
      <AnswerActions
        content="answer"
        paperNote={{ label: "写入笔记", onClick }}
      />,
    ),
  );
  const noteButton = () =>
    row().querySelector<HTMLButtonElement>(".chat-paper-note-button")!;
  expect(noteButton().getAttribute("aria-label")).toBe("写入笔记");

  await act(async () => noteButton().click());
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(row().hasAttribute("data-note-saved")).toBe(true);
  expect(noteButton().getAttribute("aria-label")).toBe("已写入笔记");

  await act(async () => vi.advanceTimersByTime(COPIED_HOLD_MS));
  expect(row().hasAttribute("data-note-saved")).toBe(false);
  expect(noteButton().getAttribute("aria-label")).toBe("写入笔记");

  onClick.mockResolvedValueOnce(false);
  await act(async () => noteButton().click());
  expect(row().hasAttribute("data-note-saved")).toBe(false);
  expect(noteButton().getAttribute("aria-label")).toBe("写入笔记");
});
