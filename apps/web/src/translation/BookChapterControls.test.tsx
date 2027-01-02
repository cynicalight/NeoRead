// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Processing } from "@neoread/core";
import { api, type ChapterTranslationStatus } from "@neoread/api";
import { BookChapterControls } from "./BookChapterControls";
import {
  chapterPhase,
  useChapterTranslation,
  type ChapterQuery,
} from "./chapterTranslation";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock("@neoread/api", () => ({
  api: {
    assistance: vi.fn(),
    setAssistance: vi.fn(),
    chapterTranslationStatus: vi.fn(),
  },
}));

let root: Root, host: HTMLDivElement;
const job: Processing = {
  documentId: "book",
  phase: "ready",
  status: "complete",
  enabled: true,
  pagesDone: 0,
  pagesTotal: 0,
  translationsDone: 0,
  translationsTotal: 0,
  detail: "",
  updatedAt: "2026-11-08T00:00:00Z",
};
const counts = (
  value: Partial<ChapterTranslationStatus>,
): ChapterTranslationStatus => ({
  key: "c1",
  title: "第一章",
  total: 4,
  idle: 0,
  pending: 0,
  running: 0,
  complete: 0,
  failed: 0,
  unparsed: 0,
  parsing: false,
  ...value,
});
const onRequest = vi.fn(async () => {});
const onChange = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(api.assistance).mockResolvedValue(job);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});
async function render(status?: ChapterTranslationStatus, processing = job) {
  await act(async () =>
    root.render(
      <BookChapterControls
        documentId="book"
        processing={processing}
        status={status}
        onRequest={onRequest}
        onChange={onChange}
      />,
    ),
  );
}
const button = () => host.querySelector<HTMLButtonElement>("button")!;

it("derives the button from the chapter, treating failed paragraphs as done", () => {
  expect(chapterPhase(counts({ idle: 1, complete: 3 }), true)).toBe(
    "untranslated",
  );
  expect(chapterPhase(counts({ unparsed: 2 }), true)).toBe("untranslated");
  expect(chapterPhase(counts({ pending: 1, idle: 3 }), true)).toBe(
    "translating",
  );
  expect(chapterPhase(counts({ parsing: true, unparsed: 3 }), true)).toBe(
    "translating",
  );
  expect(chapterPhase(counts({ running: 1 }), false)).toBe("paused");
  expect(chapterPhase(counts({ complete: 3, failed: 1 }), true)).toBe(
    "complete",
  );
});

it("waits for the chapter, then requests it", async () => {
  await render(undefined);
  expect(button().disabled).toBe(true);
  await render(counts({ idle: 4 }));
  expect(host.textContent).toBe("翻译本章");
  await act(async () => button().click());
  expect(onRequest).toHaveBeenCalledOnce();
  expect(api.setAssistance).not.toHaveBeenCalled();
  expect(onChange).toHaveBeenCalled();
});

it("pauses a chapter in progress and continues it through a chapter request", async () => {
  await render(counts({ pending: 2, complete: 2 }));
  expect(host.textContent).toBe("暂停翻译");
  await act(async () => button().click());
  expect(api.setAssistance).toHaveBeenCalledWith("book", "pause");
  await render(counts({ pending: 2, complete: 2 }), {
    ...job,
    enabled: false,
    status: "paused",
  });
  expect(host.textContent).toBe("继续翻译");
  await act(async () => button().click());
  expect(onRequest).toHaveBeenCalledOnce();
});

it("keeps document pause available across unresolved, idle and finished chapters", async () => {
  const processing: Processing = {
    ...job,
    status: "running",
    translationScopeKind: "chapter",
    translationBlocks: ["p2-b1"],
  };
  vi.mocked(api.assistance).mockResolvedValue(processing);
  for (const status of [
    undefined,
    counts({ idle: 4 }),
    counts({ complete: 4 }),
  ]) {
    await act(async () =>
      root.render(
        <BookChapterControls
          documentId="book"
          processing={processing}
          status={status}
          activeChapter={{ fromPage: 2, toPage: 5 }}
          stale={!status}
          onRequest={onRequest}
          onChange={onChange}
        />,
      ),
    );
    expect(button().textContent).toContain("2–5");
    expect(button().disabled).toBe(false);
    await act(async () => button().click());
    expect(api.setAssistance).toHaveBeenLastCalledWith("book", "pause");
  }
  expect(api.setAssistance).toHaveBeenCalledTimes(3);
  expect(onRequest).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="重新翻译本章"]')).not.toBeNull();
});

it("only offers pause for enabled automatic conversions after prose completes", async () => {
  const images = {
    ...job,
    converting: { status: "running", detail: "" },
  } as Processing;
  const chapter = counts({ idle: 4 });
  await render(chapter, images);
  expect(host.textContent).toBe("翻译本章");
  const batch = { ...images, automaticConversionBlock: "p2-b1" };
  await render(chapter, batch);
  expect(button().textContent).toBe("暂停翻译");
  await render(chapter, { ...batch, enabled: false });
  expect(host.textContent).toBe("翻译本章");
});

it("offers the chapter while a single paragraph is queued, running, or waiting", async () => {
  const paragraph = { ...job, translationBlocks: ["p3"] };
  const cases: [ChapterTranslationStatus, Processing][] = [
    [counts({ pending: 1, idle: 3 }), { ...paragraph, status: "queued" }],
    [
      counts({ running: 1, complete: 1, idle: 2 }),
      { ...paragraph, status: "running", translationScopeKind: "paragraph" },
    ],
    [counts({ pending: 1, idle: 3 }), { ...paragraph, status: "waiting" }],
    [counts({ idle: 4 }), { ...paragraph, status: "running" }],
  ];
  for (const [status, processing] of cases) {
    vi.mocked(api.assistance).mockResolvedValue(processing);
    await render(status, processing);
    expect(host.textContent).toBe("翻译本章");
    expect(button().disabled).toBe(false);
    onRequest.mockClear();
    await act(async () => button().click());
    expect(onRequest).toHaveBeenCalledOnce();
  }
  expect(api.setAssistance).not.toHaveBeenCalled();
});

it("keeps pause and continue for a chapter scope", async () => {
  const chapter: Processing = {
    ...job,
    status: "running",
    translationBlocks: ["p1", "p2"],
    translationScopeKind: "chapter",
  };
  vi.mocked(api.assistance).mockResolvedValue(chapter);
  await render(counts({ running: 1, pending: 1, complete: 2 }), chapter);
  expect(host.textContent).toBe("暂停翻译");
  await act(async () => button().click());
  expect(api.setAssistance).toHaveBeenCalledWith("book", "pause");
  expect(onRequest).not.toHaveBeenCalled();
  const paused: Processing = {
    ...chapter,
    enabled: false,
    status: "paused",
    updatedAt: "2026-11-09T00:00:00Z",
  };
  vi.mocked(api.assistance).mockResolvedValue(paused);
  await render(counts({ pending: 2, complete: 2 }), paused);
  expect(host.textContent).toBe("继续翻译");
  await act(async () => button().click());
  expect(onRequest).toHaveBeenCalledOnce();
});

it("keeps a finished chapter finished and stale counts inert during a paragraph task", async () => {
  const paragraph = {
    ...job,
    status: "running" as const,
    translationBlocks: ["p9"],
  };
  vi.mocked(api.assistance).mockResolvedValue(paragraph);
  await render(counts({ complete: 4 }), paragraph);
  expect(button().getAttribute("aria-label")).toBe("重新翻译本章");
  await act(async () =>
    root.render(
      <BookChapterControls
        documentId="book"
        processing={paragraph}
        status={counts({ key: "c2", pending: 1, idle: 3 })}
        stale
        onRequest={onRequest}
        onChange={onChange}
      />,
    ),
  );
  expect(host.textContent).toBe("翻译本章");
  expect(button().disabled).toBe(true);
});

it("shows only retranslation for a finished chapter and confirms it", async () => {
  await render(counts({ running: 1, complete: 3 }));
  await render(counts({ complete: 3, failed: 1 }));
  expect(host.textContent).toBe("");
  expect(host.querySelectorAll("button")).toHaveLength(1);
  const restart = host.querySelector<HTMLButtonElement>(
    '[aria-label="重新翻译本章"]',
  )!;
  expect(restart.querySelector("svg")).not.toBeNull();
  await act(async () => restart.click());
  expect(onRequest).not.toHaveBeenCalled();
  const confirm = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="alertdialog"] button',
    ),
  ].find((b) => b.textContent === "开始重新翻译")!;
  await act(async () => confirm.click());
  expect(onRequest).toHaveBeenCalledWith(true);
  expect(onChange).toHaveBeenCalled();
});

it("shows only retranslation when arriving at a finished chapter", async () => {
  await render(counts({ key: "c1", idle: 4 }));
  await render(counts({ key: "c2", complete: 4 }));
  expect(host.textContent).toBe("");
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(button().getAttribute("aria-label")).toBe("重新翻译本章");
});

it("does not act on counts fetched for an earlier anchor", async () => {
  await act(async () =>
    root.render(
      <BookChapterControls
        documentId="book"
        processing={job}
        status={counts({ pending: 1 })}
        stale
        onRequest={onRequest}
        onChange={onChange}
      />,
    ),
  );
  expect(button().disabled).toBe(true);
});

it("hides counts once the anchor leaves their file and marks moves within it stale", async () => {
  vi.mocked(api.chapterTranslationStatus).mockImplementation(
    async (_id, query) =>
      counts({
        key: "location" in query ? query.location.href : "",
        complete: 4,
      }),
  );
  let seen: ReturnType<typeof useChapterTranslation> | undefined;
  function Probe({ query }: { query: ChapterQuery }) {
    seen = useChapterTranslation("book", query, "r");
    return null;
  }
  const at = (href: string, blockId: string): ChapterQuery => ({
    location: { type: "epub", href, blockId },
  });
  const show = (query: ChapterQuery) =>
    act(async () => root.render(<Probe query={query} />));
  await show(at("a.xhtml", "a1"));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(seen?.status?.key).toBe("a.xhtml");
  expect(seen?.stale).toBe(false);
  await show(at("a.xhtml", "a2"));
  expect(seen?.status?.key).toBe("a.xhtml");
  expect(seen?.stale).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(seen?.stale).toBe(false);
  await show(at("b.xhtml", "b1"));
  expect(seen?.status).toBeUndefined();
  expect(seen?.stale).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(seen?.status?.key).toBe("b.xhtml");
});
