import { expect, it } from "vitest";
import type { Document } from "@neoread/core";
import {
  filterDocuments,
  initialFilters,
  libraryTags,
  matchTagBoard,
  moveTag,
  tagKey,
} from "./library";
import { relocateDocumentPins } from "./papers/model";
const makeDoc = (patch: Partial<Document>): Document => ({
  id: "1",
  type: "pdf",
  title: "Security",
  author: "Alice",
  size: 100,
  createdAt: "2026-10-01",
  lastOpenedAt: "2026-10-02",
  favorite: false,
  percentage: 0,
  category: "paper",
  categorySource: "ai",
  classificationStatus: "done",
  classificationError: "",
  library: "books",
  metadata: {},
  readingStatus: "unread",
  noteCount: 0,
  highlightCount: 0,
  openQuestionCount: 0,
  related: [],
  folders: [],
  tags: [],
  ...patch,
});
const documents = [
  makeDoc({
    id: "paper",
    favorite: true,
    tags: ["Web", "安全"],
    percentage: 0.5,
  }),
  makeDoc({ id: "article", category: "article", tags: ["web"], percentage: 1 }),
  makeDoc({
    id: "book",
    category: "book",
    type: "epub",
    tags: ["安全"],
    title: "A book",
  }),
];
it("combines format, search and all selected tags", () => {
  const filters = {
    ...initialFilters,
    format: "pdf",
    tags: ["web", "安全"],
  };
  expect(
    filterDocuments(documents, " alice ", filters).map((d) => d.id),
  ).toEqual(["paper"]);
  expect(
    filterDocuments(documents, "", {
      ...initialFilters,
      tags: ["WEB", "安全"],
    }).map((d) => d.id),
  ).toEqual(["paper"]);
  expect(
    filterDocuments(documents, "", { ...filters, format: "epub" }),
  ).toEqual([]);
});
it("searches titles and tags and sorts without mutating the library", () => {
  expect(
    filterDocuments(documents, "安全", initialFilters).map((d) => d.id),
  ).toEqual(["paper", "book"]);
  expect(
    filterDocuments(documents, "", {
      ...initialFilters,
      sort: "title",
    })[0].id,
  ).toBe("book");
  expect(documents[0].id).toBe("paper");
  expect(
    libraryTags(documents).filter((tag) => tag.toLowerCase() === "web"),
  ).toEqual(["Web"]);
});

it("moves document pins into the library that holds the document", () => {
  const docs = [
    makeDoc({ id: "b", library: "books" }),
    makeDoc({ id: "p", library: "papers" }),
  ];
  expect(
    relocateDocumentPins(
      {
        papers: { pinned: ["doc:b", "view:reading", "doc:p", "doc:gone"] },
        books: { pinned: ["view:done"], cardScale: 1.2 },
      },
      docs,
    ),
  ).toEqual({
    papers: { pinned: ["view:reading", "doc:p", "doc:gone"] },
    books: { pinned: ["doc:b", "view:done"], cardScale: 1.2 },
  });
  expect(
    relocateDocumentPins({ papers: { pinned: ["doc:p"] } }, docs),
  ).toBeNull();
});

it("matches saved tag combinations in all/any mode and updates when document tags change", () => {
  const board = { tags: ["WEB", "安全"], match: "all" as const };
  expect(matchTagBoard(documents, board).map((d) => d.id)).toEqual(["paper"]);
  expect(
    matchTagBoard(documents, { ...board, match: "any" }).map((d) => d.id),
  ).toEqual(["paper", "article", "book"]);
  const updated = documents.map((d) =>
    d.id === "article" ? { ...d, tags: ["web", "安全"] } : d,
  );
  expect(matchTagBoard(updated, board).map((d) => d.id)).toEqual([
    "paper",
    "article",
  ]);
  expect(
    matchTagBoard(documents, { tags: ["deleted-tag"], match: "all" }),
  ).toEqual([]);
  expect(board.tags).toEqual(["WEB", "安全"]);
});

it("folds tag case like the server", () => {
  // Go's strings.ToLower has no final sigma and maps İ to i.
  expect(tagKey("ΟΣ")).toBe(tagKey("οσ"));
  expect(tagKey("ΟΣ")).not.toBe(tagKey("ος"));
  expect(tagKey("İ")).toBe("i");
});

it("moves a tag next to another and leaves the list alone when nothing moves", () => {
  const tags = ["Agent", "LLM", "RL", "Zero"];
  expect(moveTag(tags, "Zero", "Agent", "before")).toEqual([
    "Zero",
    "Agent",
    "LLM",
    "RL",
  ]);
  expect(moveTag(tags, "agent", "rl", "after")).toEqual([
    "LLM",
    "RL",
    "Agent",
    "Zero",
  ]);
  expect(moveTag(tags, "LLM", "RL", "before")).toBe(tags);
  expect(moveTag(tags, "RL", "LLM", "after")).toBe(tags);
  expect(moveTag(tags, "LLM", "llm", "after")).toBe(tags);
  expect(moveTag(tags, "missing", "LLM", "after")).toBe(tags);
  expect(moveTag(tags, "LLM", "missing", "after")).toBe(tags);
  expect(tags).toEqual(["Agent", "LLM", "RL", "Zero"]);
});
