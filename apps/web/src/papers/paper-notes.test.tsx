// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Annotation, Document } from "@neoread/core";
import { api } from "@neoread/api";
import { readPaperNote } from "../paper-note-state";
import { PaperNotes } from "./PaperNotes";
vi.mock("@neoread/api", () => ({
  api: {
    annotations: vi.fn(),
    // The stream announces one revision, then stays open until aborted.
    annotationStream: vi.fn(
      (_id: string, signal: AbortSignal, onRevision: (r: string) => void) => {
        onRevision("1");
        // The tsconfig lib predates Promise.withResolvers.
        return new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve()),
        );
      },
    ),
  },
  reportDiagnostic: vi.fn(),
}));
vi.mock("../paper-note-state", () => ({ readPaperNote: vi.fn() }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const doc = {
  id: "paper",
  noteCount: 1,
  highlightCount: 24,
} as Document;
const mark = (i: number, kind: Annotation["kind"] = "highlight") =>
  ({
    id: `a${i}`,
    documentId: doc.id,
    kind,
    location: { type: "pdf", page: i + 1, y: 0 },
    quote: `quote ${i}`,
    note: kind === "note" ? `note ${i}` : "",
    color: "#e6b94c",
    createdAt: "2026-12-10T00:00:00Z",
  }) as Annotation;

it("stays collapsed without loading, then lists notes in pages of twenty", async () => {
  vi.useFakeTimers();
  vi.mocked(api.annotations).mockResolvedValue([
    mark(0, "bookmark"),
    mark(1, "question"),
    mark(2, "note"),
    ...Array.from({ length: 24 }, (_, i) => mark(i + 3)),
  ]);
  vi.mocked(readPaperNote).mockResolvedValue("  summary of the paper \n");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PaperNotes doc={doc} />));
    const trigger = host.querySelector("button")!;
    expect(trigger.textContent).toBe("笔记");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(api.annotations).not.toHaveBeenCalled();
    expect(readPaperNote).not.toHaveBeenCalled();

    await act(async () => trigger.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".paper-notes-document")?.textContent).toBe(
      "summary of the paper",
    );
    const items = () => [...host.querySelectorAll(".paper-note-item")];
    // Bookmarks and questions are not notes; the note sorts by page.
    expect(items()).toHaveLength(20);
    expect(items()[0]?.textContent).toContain("note 2");
    const quotes = items().map(
      (i) => i.querySelector("blockquote")?.textContent,
    );
    expect(quotes).not.toContain("quote 0");
    expect(quotes).not.toContain("quote 1");

    const more = [...host.querySelectorAll("button")].find((b) =>
      b.textContent.includes("显示更多"),
    )!;
    expect(more.textContent).toContain("5");
    await act(async () => more.click());
    expect(items()).toHaveLength(25);
    expect(host.textContent).not.toContain("显示更多");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("says so when the paper has neither a note nor annotations", async () => {
  vi.useFakeTimers();
  vi.mocked(api.annotations).mockResolvedValue([mark(0, "bookmark")]);
  vi.mocked(readPaperNote).mockResolvedValue("");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PaperNotes doc={{ ...doc, noteCount: 0, highlightCount: 0 }} />,
      ),
    );
    const trigger = host.querySelector("button")!;
    expect(trigger.textContent).toBe("笔记");
    await act(async () => trigger.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(host.textContent).toContain("还没有笔记或标注");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
