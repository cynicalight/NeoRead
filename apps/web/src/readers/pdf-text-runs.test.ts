import type { PDFPageProxy } from "pdfjs-dist";
import { expect, it, vi } from "vitest";
import { pdfTextRuns } from "./pdf-text-runs";

function pageFixture(fontsLoaded: boolean) {
  let ready = fontsLoaded;
  const getOperatorList = vi.fn(async () => {
    ready = true;
  });
  const fontMetadata = {
    roman: { name: "NimbusRomNo9L-Regu" },
    bold: { name: "Subset+NimbusRomNo9L-Medi" },
  };
  const page = {
    userUnit: 1,
    getTextContent: async () => ({
      items: [
        {
          str: "Heading",
          fontName: "bold",
          width: 10,
          height: 10,
          transform: [1, 0, 0, 1, 10, 60],
        },
        {
          str: "Body",
          fontName: "roman",
          width: 10,
          height: 10,
          transform: [1, 0, 0, 1, 50, 60],
        },
        {
          str: "Rotated",
          fontName: "bold",
          width: 10,
          height: 10,
          transform: [0, 1, -1, 0, 10, 60],
        },
      ],
      styles: {},
    }),
    commonObjs: {
      has: () => ready,
      get: (name: keyof typeof fontMetadata) => fontMetadata[name],
    },
    getOperatorList,
    getViewport: () => ({
      width: 100,
      height: 100,
      convertToViewportPoint: (x: number, y: number) => [x, 100 - y],
    }),
  } as unknown as PDFPageProxy;
  return { page, getOperatorList };
}

it.each([true, false])(
  "reads embedded bold fonts and reuses loaded metadata=%s",
  async (loaded) => {
    const { page, getOperatorList } = pageFixture(loaded);
    expect(await pdfTextRuns(page)).toEqual([
      { text: "Heading", x: 0.15, y: 0.37, bold: true },
      { text: "Body", x: 0.55, y: 0.37, bold: false },
    ]);
    expect(getOperatorList).toHaveBeenCalledTimes(loaded ? 0 : 1);
  },
);

it("drops overprinted headings but keeps actual repeats on the page", async () => {
  const { page } = pageFixture(true);
  const content = await page.getTextContent();
  const heading = content.items[0];
  const copy = (x: number, y: number) => ({
    ...heading,
    transform: [1, 0, 0, 10, x, y],
  });
  content.items = [
    copy(10, 60),
    copy(10.4, 60.1),
    copy(50, 60),
    copy(10, 40),
  ];
  page.getTextContent = async () => content;
  const runs = await pdfTextRuns(page);
  expect(runs.map(({ x, y }) => [x, y])).toEqual([
    [0.15, 0.37],
    [0.55, 0.37],
    [0.15, 0.57],
  ]);
});

it("waits for an embedded font that resolves after the operator list", async () => {
  const { page } = pageFixture(false);
  const { get, has } = page.commonObjs;
  let loaded = false;
  page.commonObjs.has = (name) => has(name) && (name !== "bold" || loaded);
  page.commonObjs.get = (name, callback) => {
    if (!callback) return get(name);
    queueMicrotask(() => {
      loaded = true;
      callback(get(name));
    });
  };
  expect((await pdfTextRuns(page)).map((run) => run.bold)).toEqual([true, false]);
});

it("rejects missing fonts so an incomplete page is not cached", async () => {
  vi.useFakeTimers();
  try {
    const { page } = pageFixture(false);
    page.commonObjs.has = () => false;
    page.commonObjs.get = () => null;
    const failed = expect(pdfTextRuns(page)).rejects.toThrow(/font/i);
    await Promise.all([failed, vi.runAllTimersAsync()]);
  } finally {
    vi.useRealTimers();
  }
});

it("reads bold and regular text from a real PDF page", async () => {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const source = await PDFDocument.create();
  const page = source.addPage();
  page.drawText("Bold heading", {
    x: 60,
    y: 710,
    font: await source.embedFont(StandardFonts.TimesRomanBold),
  });
  page.drawText("Regular text", {
    x: 60,
    y: 680,
    font: await source.embedFont(StandardFonts.TimesRoman),
  });
  const task = getDocument({
    data: await source.save(),
    useSystemFonts: true,
    fontExtraProperties: true,
  });
  try {
    const pdf = await task.promise;
    expect(
      (await pdfTextRuns(await pdf.getPage(1))).map(({ text, bold }) => ({
        text,
        bold,
      })),
    ).toEqual([
      { text: "Bold heading", bold: true },
      { text: "Regular text", bold: false },
    ]);
  } finally {
    await task.destroy();
  }
}, 30_000);
