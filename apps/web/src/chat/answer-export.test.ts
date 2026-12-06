import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, Message, SourceReference } from "@neoread/core";
import {
  answerNoteTargets,
  appendAnswerToPaperNote,
  formatAnswerWithNeoReadLinks,
} from "./answer-export";

const noteMock = {
  body: "",
  load: vi.fn(),
  getSnapshot: vi.fn(),
  edit: vi.fn(),
  flush: vi.fn(),
};

vi.mock("../paper-note-state", () => ({
  getPaperNote: vi.fn(() => noteMock),
}));

vi.mock("../document-export", () => ({
  exportMarkdownFile: vi.fn(async () => "download"),
}));

const docs: Document[] = [
  {
    id: "paper-a",
    type: "pdf",
    title: "Attention Is All You Need",
    author: "Vaswani",
    size: 100,
    createdAt: "2026-01-01T00:00:00Z",
    lastOpenedAt: "",
    favorite: false,
    percentage: 0,
    category: "paper",
    categorySource: "default",
    classificationStatus: "idle",
    classificationError: "",
    tags: [],
    folders: [],
    library: "papers",
    metadata: {},
    readingStatus: "unread",
    noteCount: 0,
    highlightCount: 0,
    openQuestionCount: 0,
    related: [],
  },
  {
    id: "paper-b",
    type: "epub",
    title: "Deep Learning Book",
    author: "Goodfellow",
    size: 200,
    createdAt: "2026-01-02T00:00:00Z",
    lastOpenedAt: "",
    favorite: false,
    percentage: 0,
    category: "paper",
    categorySource: "default",
    classificationStatus: "idle",
    classificationError: "",
    tags: [],
    folders: [],
    library: "papers",
    metadata: {},
    readingStatus: "reading",
    noteCount: 0,
    highlightCount: 0,
    openQuestionCount: 0,
    related: [],
  },
];

describe("answer-export", () => {
  beforeEach(() => {
    noteMock.body = "";
    noteMock.load.mockReset().mockResolvedValue(undefined);
    noteMock.getSnapshot.mockReset().mockImplementation(() => ({
      body: noteMock.body,
      status: "saved",
      error: "",
    }));
    noteMock.edit.mockReset().mockImplementation((next: string) => {
      noteMock.body = next;
    });
    noteMock.flush.mockReset().mockImplementation(async () => noteMock.body);
  });

  it("rewrites inline citations to neoread://open links while leaving fenced code untouched", () => {
    const references: SourceReference[] = [
      {
        sourceId: "S1",
        blockId: "paper-a-p3-b1",
        documentId: "paper-a",
        text: "Scaled dot-product attention",
        location: { type: "pdf", page: 3 },
      },
      {
        sourceId: "S2",
        blockId: "paper-b-ch2-b1",
        documentId: "paper-b",
        text: "Optimization overview",
        location: { type: "epub", href: "ch2.xhtml", blockId: "b1" },
      },
    ];
    const content = [
      "核心结论见 [S1] 与 [paper-b-ch2-b1]。",
      "```ts",
      "const keep = '[S1]';",
      "```",
    ].join("\n");

    const exported = formatAnswerWithNeoReadLinks(content, {
      references,
      webSources: [
        {
          id: "w1",
          kind: "page",
          title: "Spec",
          url: "https://example.com/spec",
          retrievedAt: "2026-01-01T00:00:00Z",
        },
      ],
      documents: docs,
    });

    expect(exported).toContain(
      "[Attention Is All You Need · 第 3 页](neoread://open?id=paper-a&page=3)",
    );
    expect(exported).toContain(
      "[Deep Learning Book · EPUB 原文](neoread://open?id=paper-b)",
    );
    expect(exported).toContain("const keep = '[S1]';");
    expect(exported).toContain("### 原文参考");
    expect(exported).toContain("### 网页参考");
    expect(exported).toContain("[Spec](https://example.com/spec)");
  });

  it("appends answer markdown onto existing note content without clobbering unsaved text", async () => {
    noteMock.body = "已有手写笔记";
    await appendAnswerToPaperNote("paper-a", "AI 总结内容");
    expect(noteMock.load).toHaveBeenCalledTimes(1);
    expect(noteMock.edit).toHaveBeenCalledWith(
      "已有手写笔记\n\n---\n\nAI 总结内容\n",
    );
    expect(noteMock.flush).toHaveBeenCalledTimes(1);
  });

  it("prioritizes cited and scoped papers for note target selection", () => {
    const message: Message = {
      id: "m1",
      documentId: "",
      role: "assistant",
      content: "对比",
      createdAt: "2026-01-03T00:00:00Z",
      references: [
        {
          sourceId: "S1",
          documentId: "paper-b",
          text: "quote",
          location: { type: "epub", href: "ch1.xhtml" },
        },
      ],
    };
    const targets = answerNoteTargets(message, docs, ["paper-a"]);
    expect(targets.map((item) => item.id)).toEqual(["paper-b", "paper-a"]);
  });
});
