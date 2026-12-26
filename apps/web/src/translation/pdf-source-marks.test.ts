// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Annotation, PDFBlock, ReaderAdapter } from "@neoread/core";
import { pdfSourceMarkRanges } from "./pdf-source-marks";

const bounds = { x: 0, y: 0, width: 1, height: 1 };
const blocks = [
  { id: "b", page: 1, label: "text", bounds, text: "Alpha beta. Alpha gamma." },
] as PDFBlock[];
const mark = (location: Annotation["location"]): Annotation => ({
  id: "a",
  documentId: "doc",
  kind: "highlight",
  quote: "",
  note: "",
  color: "#e6b94c",
  createdAt: "",
  location,
});
const anchor = { blockId: "b", page: 1, bounds, source: "Alpha" };
const texts = (ranges: Range[]) => ranges.map((r) => r.toString());
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => host.remove());
const reflow = () => {
  host.innerHTML =
    '<div data-reflow-source="b">' +
    '<span data-source-sentence="0">Alpha beta. </span>' +
    '<span data-source-sentence="1">Alpha gamma.</span></div>';
};

it("rejects ambiguous continuation marks when the original offset is unavailable", () => {
  reflow();
  const ranges = (saved: typeof anchor & { text?: string; start?: number }) =>
    pdfSourceMarkRanges(
      host,
      mark({ type: "pdf", page: 1, sourceAnchors: [saved] }),
      blocks,
      {} as ReaderAdapter,
      [
        {
          blockId: "b",
          sourceHash: "b",
          status: "complete",
          group: { generation: "old", members: ["b", "next"] },
          sentences: [
            {
              source: "Alpha beta. Alpha gamma.",
              target: "译文",
              parts: [
                {
                  blockId: "b",
                  sourceHash: "b",
                  page: 1,
                  start: 0,
                  end: 24,
                  text: "Alpha beta. Alpha gamma.",
                },
              ],
            },
          ],
        },
      ],
    );
  expect(ranges(anchor)).toEqual([]);
  expect(ranges({ ...anchor, text: "Older Alpha", start: 6 })).toEqual([]);
  expect(
    ranges({ ...anchor, text: "Alpha beta. Alpha gamma.", start: 12 }).at(0)
      ?.startContainer.parentElement?.dataset.sourceSentence,
  ).toBe("1");
});

it("keeps soft hyphens in joined reflow offsets but excludes them in the PDF text layer", () => {
  const text = "sum\u00admary. Next. Next.";
  const start = text.lastIndexOf("Next.");
  const saved = mark({
    type: "pdf",
    page: 1,
    sourceAnchors: [
      { ...anchor, source: "Next.", text, start, end: start + 5 },
    ],
  });
  const physical = [{ ...blocks[0], text }];
  const sentenceRanges = vi.fn(() => []);
  const engine = { sentenceRanges } as unknown as ReaderAdapter;
  pdfSourceMarkRanges(host, saved, physical, engine);
  expect(sentenceRanges).toHaveBeenCalledWith([
    expect.objectContaining({ sourceOffset: "summary.Next.".length }),
  ]);
  host.innerHTML =
    '<div data-reflow-source="b"><span data-source-sentence="0">summary. Next. Next.</span></div>';
  host.querySelector<HTMLElement>("span")!.dataset.anchor = text;
  const ranges = pdfSourceMarkRanges(host, saved, physical, engine, [
    {
      blockId: "b",
      sourceHash: "b",
      status: "complete",
      group: { generation: "g", members: ["b", "next"] },
      sentences: [
        {
          source: "summary. Next. Next.",
          target: "译文",
          parts: [
            {
              blockId: "b",
              sourceHash: "b",
              page: 1,
              text,
              start: 0,
              end: text.length,
            },
          ],
        },
      ],
    },
  ]);
  expect(texts(ranges)).toEqual(["Next."]);
  expect(ranges[0].startOffset).toBe("summary. Next. ".length);
});
it("restricts a PDF rectangle to the covered member of a repeated quote", () => {
  reflow();
  const members = ["b", "next"];
  const physical = ["Alpha beta.", "Alpha gamma."].map((text, i) => ({
    id: members[i] ?? "",
    text,
    page: i + 1,
    bounds,
    label: "text",
  }));
  const ranges = pdfSourceMarkRanges(
    host,
    mark({ type: "pdf", page: 2, quote: "Alpha", rects: [bounds] }),
    physical,
    {} as ReaderAdapter,
    [
      {
        blockId: "b",
        sourceHash: "b",
        status: "complete",
        group: { generation: "g", members },
        sentences: physical.map((b) => ({
          source: b.text,
          target: "译文",
          parts: [
            {
              blockId: b.id,
              sourceHash: b.id,
              page: b.page,
              start: 0,
              end: b.text.length,
              text: b.text,
            },
          ],
        })),
      },
    ],
  );
  expect(texts(ranges)).toEqual(["Alpha"]);
  expect(
    ranges.at(0)?.startContainer.parentElement?.dataset.sourceSentence,
  ).toBe("1");
});

it("uses saved offsets while the paragraph renders the same text", () => {
  reflow();
  const ranges = pdfSourceMarkRanges(
    host,
    mark({
      type: "pdf",
      page: 1,
      sourceAnchors: [
        { ...anchor, start: 12, end: 17, text: "Alpha beta. Alpha gamma." },
      ],
    }),
    blocks,
    {} as ReaderAdapter,
  );
  expect(texts(ranges)).toEqual(["Alpha"]);
  expect(ranges[0].startContainer.parentElement?.dataset.sourceSentence).toBe(
    "1",
  );
});

it("keeps a repeated word on the same sentence across reflow spacing and the PDF text layer", () => {
  const text = "Alpha beta.  Alpha gamma.";
  const location = mark({
    type: "pdf",
    page: 1,
    sourceAnchors: [{ ...anchor, text, start: 13, end: 18 }],
  });
  const source = [{ ...blocks[0], text }];
  const sentenceRanges = vi.fn(() => []);
  const engine = { sentenceRanges } as unknown as ReaderAdapter;
  pdfSourceMarkRanges(host, location, source, engine);
  expect(sentenceRanges).toHaveBeenCalledWith([
    expect.objectContaining({ sourceOffset: "Alphabeta.".length }),
  ]);
  reflow();
  const [range] = pdfSourceMarkRanges(host, location, source, engine);
  expect(range.startContainer.parentElement?.dataset.sourceSentence).toBe("1");
});

it("keeps the second occurrence in excerpts and PDF when spacing changes around a soft hyphen", () => {
  const first = "Alpha be\u00adta.";
  const text = first + "  Alpha gamma.";
  const start = text.lastIndexOf("Alpha");
  const source = [{ ...blocks[0], text: first + " Alpha gamma." }];
  const saved = mark({
    type: "pdf",
    page: 1,
    sourceAnchors: [{ ...anchor, text, start, end: start + 5 }],
  });
  const sentenceRanges = vi.fn(() => []);
  const engine = { sentenceRanges } as unknown as ReaderAdapter;
  pdfSourceMarkRanges(host, saved, source, engine);
  expect(sentenceRanges).toHaveBeenCalledWith([
    expect.objectContaining({ sourceOffset: "Alphabeta.".length }),
  ]);
  reflow();
  host.querySelector('[data-source-sentence="0"]')!.textContent = first + " ";
  const [range] = pdfSourceMarkRanges(host, saved, source, engine);
  expect(range.startContainer.parentElement?.dataset.sourceSentence).toBe("1");
  host.innerHTML =
    '<div data-reflow-source="b" data-excerpts>' +
    '<div data-source-sentence="1" data-source-start="13">Alpha gamma. </div></div>';
  expect(texts(pdfSourceMarkRanges(host, saved, source, engine))).toEqual([
    "Alpha",
  ]);
});

it("clips a cross-sentence mark to each visible excerpt, excluding spacer text", () => {
  host.innerHTML =
    '<div data-reflow-source="b" data-excerpts>' +
    '<div data-source-sentence="0" data-source-start="0">Alpha <b>beta.</b> </div>' +
    '<div data-source-sentence="1" data-source-start="12">Alpha gamma. </div></div>';
  const text = blocks[0].text;
  const ranges = (start: number, end: number) =>
    texts(
      pdfSourceMarkRanges(
        host,
        mark({
          type: "pdf",
          page: 1,
          sourceAnchors: [
            { ...anchor, text, start, end, source: text.slice(start, end) },
          ],
        }),
        blocks,
        {} as ReaderAdapter,
      ),
    );
  expect(ranges(6, 17)).toEqual(["beta.", "Alpha"]);
  host.querySelector('[data-source-sentence="0"]')!.remove();
  expect(ranges(6, 17)).toEqual(["Alpha"]);
  expect(ranges(0, 5)).toEqual([]);
});

it("finds the quote instead when the rendered paragraph has changed", () => {
  reflow();
  const ranges = pdfSourceMarkRanges(
    host,
    mark({
      type: "pdf",
      page: 1,
      sourceAnchors: [
        { ...anchor, source: "gamma", start: 3, end: 8, text: "Older text." },
      ],
    }),
    blocks,
    {} as ReaderAdapter,
  );
  expect(texts(ranges)).toEqual(["gamma"]);
});

it("finds a text-layer mark in the reflowed paragraphs under its rectangles", () => {
  reflow();
  const ranges = pdfSourceMarkRanges(
    host,
    mark({
      type: "pdf",
      page: 1,
      quote: "beta. Alpha",
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
    }),
    blocks,
    {} as ReaderAdapter,
  );
  // One range per sentence; the space between them is not marked.
  expect(texts(ranges)).toEqual(["beta.", "Alpha"]);
});

it("asks the PDF view for a reflow mark shown in the text layer", () => {
  const sentenceRanges = vi.fn(() => [document.createRange()]);
  const ranges = pdfSourceMarkRanges(
    host,
    mark({ type: "pdf", page: 1, sourceAnchors: [anchor] }),
    blocks,
    { sentenceRanges } as unknown as ReaderAdapter,
  );
  expect(ranges).toHaveLength(1);
  expect(sentenceRanges).toHaveBeenCalledWith([
    expect.objectContaining({ blockId: "b", sources: ["Alpha"] }),
  ]);
});
