// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { api } from "@neoread/api";
import type { Message, SourceReference } from "@neoread/core";
import { MessageMarkdown } from "../chat/MessageMarkdown";
import { useReaderStore } from "../store";
import { LibrarySources, LiveLibrarySources } from "./LibrarySources";
import { paper } from "./fixtures";

vi.mock("@neoread/api", () => ({
  api: {
    validateEvidence: vi.fn(),
    liveReadSource: vi.fn(),
    saveLibraryPreferences: vi.fn(async () => {}),
    processing: vi.fn(async () =>
      ["alpha", "alpha-beta"].map((documentId) => ({
        documentId,
        phase: "ready",
      })),
    ),
  },
}));
const papers = [
  paper({ id: "alpha", title: "观察结果" }),
  paper({
    id: "alpha-beta",
    type: "epub",
    library: "books",
    title: "实验分析",
  }),
];
const references: SourceReference[] = [
  {
    documentId: "alpha",
    sourceId: "alpha-rev-1",
    text: "First source",
    location: {
      type: "pdf",
      page: 7,
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.1 }],
    },
  },
  {
    documentId: "alpha-beta",
    sourceId: "alpha-beta-rev-2",
    text: "第二段",
    location: {
      type: "epub",
      href: "OEBPS/ch4.xhtml",
      blockId: "para7",
      start: 2,
      end: 5,
      order: { chapter: 3, block: 6 },
    },
  },
];
const message: Message = {
  id: "reply",
  role: "assistant",
  documentId: "",
  createdAt: "",
  content: "[alpha-rev-1] 和 [alpha-beta-rev-2]",
  references,
};
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.clearAllMocks();
  vi.mocked(api.validateEvidence).mockResolvedValue({ valid: true });
  useReaderStore.setState({
    documents: papers,
    active: null,
    linkTarget: null,
    libraryPreferences: { mode: "papers" },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const saved = () =>
  act(async () =>
    root.render(
      <LibrarySources message={message}>
        <MessageMarkdown content={message.content} />
      </LibrarySources>,
    ),
  );
const inlineButton = (key: string) =>
  host.querySelector<HTMLButtonElement>(
    `button[aria-label="跳转到原文段落 ${key}"]`,
  )!;
const live = (attemptId: string) =>
  act(async () =>
    root.render(
      <LiveLibrarySources
        sessionId="session"
        sources={{ runId: "run", attemptId, keys: ["alpha-beta-rev-2"] }}
      >
        <MessageMarkdown content="[alpha-beta-rev-2]" />
      </LiveLibrarySources>,
    ),
  );
it.each([0, 1])(
  "opens the cited paper at its native location using either an inline citation or a source badge (%i)",
  async (i) => {
    await saved();
    const buttons = [
      ...host.querySelectorAll<HTMLButtonElement>(
        '[aria-label="引用论文"] button',
      ),
    ];
    expect(buttons.map((button) => button.title)).toEqual([
      "观察结果 · 第 7 页",
      "实验分析 · 第 4 章",
    ]);
    const { sourceId, location, text } = references[i];
    await act(async () =>
      (i === 0 ? inlineButton(sourceId!) : buttons[i]).click(),
    );
    expect(api.validateEvidence).toHaveBeenCalledWith(
      papers[i].id,
      message.id,
      sourceId,
      expect.any(AbortSignal),
    );
    expect(useReaderStore.getState().active?.id).toBe(papers[i].id);
    expect(useReaderStore.getState().libraryPreferences.mode).toBe(
      papers[i].library,
    );
    expect(useReaderStore.getState().linkTarget).toEqual({
      id: papers[i].id,
      reference: { location, text },
    });
  },
);
it("opens a page-image citation only after the saved image evidence validates", async () => {
  const key = "alpha-page-image-8";
  const reference: SourceReference = {
    documentId: "alpha",
    sourceId: key,
    text: "PDF 第 8 页图像",
    location: { type: "pdf", page: 8 },
    precision: "page",
    pageImage: {
      page: 8,
      sourceId: key,
      bytes: 7,
      width: 612,
      height: 792,
      corpusRevision: "v1",
      contentHash: "hash",
    },
  };
  const imageMessage = {
    ...message,
    content: `[${key}]`,
    references: [reference],
  };
  await act(async () =>
    root.render(
      <LibrarySources message={imageMessage}>
        <MessageMarkdown content={imageMessage.content} />
      </LibrarySources>,
    ),
  );
  await act(async () => inlineButton(key).click());
  expect(api.validateEvidence).toHaveBeenCalledWith(
    "alpha",
    message.id,
    key,
    expect.any(AbortSignal),
  );
  expect(useReaderStore.getState().linkTarget?.reference).toEqual({
    location: reference.location,
    text: reference.text,
    pageImage: reference.pageImage,
  });
});

it("keeps a stale citation in the panel and reports the server's validation error", async () => {
  vi.mocked(api.validateEvidence).mockRejectedValueOnce(
    new Error("原文版本已更新"),
  );
  await saved();
  await act(async () => inlineButton("alpha-beta-rev-2").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "原文版本已更新",
  );
  expect(api.processing).not.toHaveBeenCalled();
  expect(useReaderStore.getState().linkTarget).toBeNull();
});
it("validates the current live attempt and discards a response from a superseded attempt", async () => {
  let finish!: (value: SourceReference) => void;
  vi.mocked(api.liveReadSource).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await live("old");
  await act(async () => inlineButton("alpha-beta-rev-2").click());
  const signal = vi.mocked(api.liveReadSource).mock.calls[0][5]!;
  await live("current");
  expect(signal.aborted).toBe(true);
  await act(async () => finish(references[1]));
  expect(useReaderStore.getState().active).toBeNull();
  vi.mocked(api.liveReadSource).mockResolvedValueOnce(references[1]);
  await act(async () => inlineButton("alpha-beta-rev-2").click());
  expect(api.liveReadSource).toHaveBeenLastCalledWith(
    "alpha-beta",
    "session",
    "run",
    "current",
    "alpha-beta-rev-2",
    expect.any(AbortSignal),
  );
  expect(useReaderStore.getState().linkTarget?.reference?.location).toEqual(
    references[1].location,
  );
});
