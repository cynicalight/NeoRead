import { beforeEach, expect, it, vi } from "vitest";
import type { Annotation, Document } from "@neoread/core";

const mocks = vi.hoisted(() => ({
  annotations: vi.fn(),
  messages: vi.fn(),
  blocks: vi.fn(),
  navigation: vi.fn(),
  annotatedPDF: vi.fn(),
}));
vi.mock("@neoread/api", () => ({
  api: {
    annotations: mocks.annotations,
    messages: mocks.messages,
    blocks: mocks.blocks,
    navigation: mocks.navigation,
  },
  publicationURL: (id: string, name: string) => `/pub/x/${id}/${name}`,
}));
vi.mock("./readers/pdf-export", () => ({ annotatedPDF: mocks.annotatedPDF }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(),
}));

import { annotatedPDFBlob } from "./annotated-pdf-export";

const doc = { id: "d1", title: "A", type: "pdf" } as Document;
const mark = (id: string, value: Partial<Annotation>) =>
  ({
    id,
    kind: "highlight",
    location: { type: "pdf", page: 1 },
    ...value,
  }) as Annotation;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.blocks.mockResolvedValue([]);
  mocks.navigation.mockResolvedValue({ revision: 0, entries: {} });
  mocks.messages.mockResolvedValue([{ id: "m1", content: "回答" }]);
  mocks.annotatedPDF.mockResolvedValue({
    bytes: new Uint8Array([37, 80, 68, 70]),
    exported: 2,
    skipped: 0,
  });
});

it("writes every PDF annotation and answer into the copy, leaving bookmarks to navigation", async () => {
  const bookmark = mark("b", { kind: "bookmark" });
  mocks.annotations.mockResolvedValue([
    mark("h", {}),
    mark("q", { kind: "question", answerId: "m1" }),
    mark("u", { kind: "underline" }),
    mark("i", { kind: "ink" }),
    bookmark,
    mark("e", { location: { type: "epub" } as Annotation["location"] }),
  ]);
  const blob = await annotatedPDFBlob(doc, new AbortController().signal);
  expect(blob.type).toBe("application/pdf");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
    new Uint8Array([37, 80, 68, 70]),
  );
  const [, source, marks, context] = mocks.annotatedPDF.mock.calls[0];
  expect(source.url).toBe("/pub/x/d1/original.pdf");
  expect(marks.map((a: Annotation) => a.id)).toEqual(["h", "q", "u", "i"]);
  expect(context).toMatchObject({
    answers: { m1: "回答" },
    navigation: expect.any(Function),
  });
});

it("does not return a copy finished after cancellation", async () => {
  const controller = new AbortController();
  mocks.annotations.mockResolvedValue([mark("h", {})]);
  mocks.annotatedPDF.mockImplementation(async () => {
    controller.abort();
    return { bytes: new Uint8Array(), exported: 1, skipped: 0 };
  });
  await expect(annotatedPDFBlob(doc, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("returns the original bytes when neither marks nor navigation changed", async () => {
  mocks.annotations.mockResolvedValue([mark("h", {})]);
  const original = new Blob(["original"]);
  const fetch = vi
    .fn()
    .mockResolvedValue({ ok: true, blob: async () => original });
  vi.stubGlobal("fetch", fetch);
  try {
    expect(
      await annotatedPDFBlob(doc, new AbortController().signal, false),
    ).toBe(original);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(fetch).toHaveBeenCalledWith(
    "/pub/x/d1/original.pdf",
    expect.anything(),
  );
  expect(mocks.annotatedPDF).not.toHaveBeenCalled();
});

it.each([
  ["an edited outline", [], { "0": { label: "Renamed" } }],
  ["a bookmark", [mark("b", { kind: "bookmark" })], {}],
])(
  "writes navigation without marks when annotations are excluded but %s exists",
  async (_, annotations, entries) => {
    mocks.annotations.mockResolvedValue([mark("h", {}), ...annotations]);
    mocks.navigation.mockResolvedValue({ revision: 1, entries });
    await annotatedPDFBlob(doc, new AbortController().signal, false);
    const [, , marks, context] = mocks.annotatedPDF.mock.calls[0];
    expect(marks).toEqual([]);
    expect(context.navigation).toEqual(expect.any(Function));
    expect(mocks.messages).not.toHaveBeenCalled();
  },
);
