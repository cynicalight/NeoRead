// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PDFBlock, TranslationBlock } from "@neoread/core";
import { ReflowSource, TranslationText } from "./TranslationText";
import example from "../../../server/internal/neoread/example-paper/paper.json";
import "../chat/MathFormula";
let host: HTMLDivElement, root: Root;
const base: PDFBlock = {
  id: "p1-b1",
  page: 1,
  label: "table",
  text: "INTERNAL CELLS 66.7 58.6",
  image: "assets/p1-b1.png",
  bounds: { x: 0, y: 0, width: 1, height: 1 },
};

it("renders the bundled dot product as math while retaining its original PDF anchor", async () => {
  const translation = example.translations.find(
    (item) => item.blockId === "p4-b12",
  ) as TranslationBlock;
  await act(async () =>
    root.render(
      <ReflowSource
        block={{
          ...base,
          id: translation.blockId,
          label: "text",
          image: undefined,
        }}
        translation={translation}
      />,
    ),
  );
  const sentence = host.querySelector('[data-source-sentence="1"]')!;
  expect(sentence.querySelector(".katex")?.textContent).toContain("∑");
  expect(host.textContent).toContain("variance 1. Then their dot product");
  expect(sentence.getAttribute("data-anchor")).toBe(
    "Then their dot product, q · k = P d k q k , has mean 0 and variance d . i =1 i i k",
  );
  expect(sentence.querySelector(".katex-error")).toBeNull();
});

it("renders every bundled mathematical source sentence without broken LaTeX", async () => {
  const translations = example.translations.filter((item) =>
    item.sentences?.some((sentence) => sentence.target.includes("$")),
  ) as TranslationBlock[];
  await act(async () =>
    root.render(
      <>
        {translations.map((translation) => (
          <ReflowSource
            key={translation.blockId}
            block={{
              ...base,
              id: translation.blockId,
              label: "text",
              image: undefined,
            }}
            translation={translation}
          />
        ))}
      </>,
    ),
  );
  for (const translation of translations) {
    for (const [index, sentence] of translation.sentences.entries()) {
      if (!sentence.target.includes("$")) continue;
      const source = host.querySelector(
        `[data-reflow-source="${translation.blockId}"] [data-source-sentence="${index}"]`,
      )!;
      expect(
        source.querySelector(".katex"),
        `${translation.blockId}:${index}`,
      ).not.toBeNull();
      expect(
        source.querySelector(".katex-error"),
        `${translation.blockId}:${index}`,
      ).toBeNull();
    }
  }
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  await import("../chat/MessageMarkdown");
  await import("./FormulaFragment");
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
async function render(
  block: PDFBlock,
  translation?: TranslationBlock,
  formulaNumber?: string,
) {
  await act(async () =>
    root.render(
      <TranslationText
        block={block}
        formulaNumber={formulaNumber}
        translation={translation}
        documentId="doc"
        retry={() => {}}
      />,
    ),
  );
  for (
    let i = 0;
    i < 80 &&
    host.querySelector(".translation-formula") == null &&
    translation?.formulaMarkdown;
    i++
  ) {
    if (
      host.querySelector("img") &&
      translation.formulaMarkdown.includes("\\unknown")
    )
      break;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
}
it.each(["table", "chart", "image"])(
  "keeps %s body out of the translation view",
  async (label) => {
    await render({ ...base, label });
    expect(host.querySelector("img")).not.toBeNull();
    expect(host.textContent).not.toContain("INTERNAL");
    expect(host.textContent).not.toContain("正在翻译");
  },
);
it("renders only the translated caption alongside the table image", async () => {
  const caption = "Table 5. Results.";
  await render(
    { ...base, caption },
    {
      blockId: base.id,
      sourceHash: "test",
      status: "complete",
      sentences: [{ source: caption, target: "表 5. 结果。" }],
    },
  );
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.textContent).toContain("表 5. 结果。");
  expect(host.textContent).not.toContain("INTERNAL");
});
it("inserts the formula-only Markdown at the formula block", async () => {
  await render(
    { ...base, label: "display_formula" },
    {
      blockId: base.id,
      sourceHash: "formula",
      status: "complete",
      sentences: [],
      formulaMarkdown: "$$\nS(i,j)=\\frac{1}{2}\\log p_R(j\\mid i)\n$$\n",
    },
  );
  for (let i = 0; i < 80 && !host.querySelector(".katex-display"); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  expect(host.querySelector(".katex-display")).not.toBeNull();
  expect(host.querySelector(".katex-error")).toBeNull();
  expect(host.querySelector("img")).toBeNull();
});
it("renders a block matrix with its rules and sized empty blocks", async () => {
  await render(
    { ...base, label: "display_formula" },
    {
      blockId: base.id,
      sourceHash: "formula",
      status: "complete",
      sentences: [],
      formulaMarkdown:
        "$$\n\\mathbf{C}(\\mathbf{x}_k^{(-)}) = \\left[\\begin{array}{c|c|c}\n\\rule{0pt}{2em}\\hspace{2em} & \\mathbf{B}'^T & \\hspace{2em} \\\\ \\hline\n\\mathbf{B}' & \\mathbf{A}' & \\\\ \\hline\n\\rule{0pt}{4em} & &\n\\end{array}\\right]\n$$\n",
    },
  );
  for (let i = 0; i < 80 && !host.querySelector(".katex-display"); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  expect(host.querySelector(".katex-error")).toBeNull();
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelectorAll(".vertical-separator")).toHaveLength(2);
  expect(host.querySelectorAll(".katex-hline")).toHaveLength(2);
  expect(host.querySelectorAll(".katex-rule").length).toBeGreaterThanOrEqual(2);
});
it("retains the original formula image for invalid LaTeX", async () => {
  await render(
    { ...base, label: "display_formula" },
    {
      blockId: base.id,
      sourceHash: "formula",
      status: "complete",
      sentences: [],
      formulaMarkdown: "$$\n\\unknowncommand{x}\n$$\n",
    },
  );
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.querySelector(".katex-error")).toBeNull();
  expect(host.querySelector(".translation-formula")).toBeNull();
});

it.each(["$$\n x=1\n$$", "$$\n\\unknowncommand{x}\n$$", ""])(
  "keeps the equation number in the formula row: %s",
  async (formulaMarkdown) => {
    await render(
      { ...base, label: "display_formula" },
      formulaMarkdown
        ? {
            blockId: base.id,
            sourceHash: "formula",
            status: "complete",
            sentences: [],
            formulaMarkdown,
          }
        : undefined,
      "(6)",
    );
    const row = host.querySelector(".translation-formula-row");
    expect(row?.querySelector(".translation-formula-number")?.textContent).toBe(
      "(6)",
    );
    expect(row?.querySelector(".translation-formula-content")).not.toBeNull();
    expect(host.querySelectorAll(".translation-formula-number")).toHaveLength(
      1,
    );
    expect(
      host.querySelector("details .translation-formula-number"),
    ).toBeNull();
  },
);

it("shows the converted equation number once, ahead of a paired block", async () => {
  await render(
    { ...base, label: "display_formula" },
    {
      blockId: base.id,
      sourceHash: "formula",
      status: "complete",
      sentences: [],
      formulaMarkdown: "$$\nx=1\n\\tag*{\\{B5\\}}\n$$\n",
    },
    "\uE001\uE002",
  );
  for (let i = 0; i < 80 && !host.querySelector(".katex-display"); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  expect(host.querySelector(".katex-display")).not.toBeNull();
  const numbers = host.querySelectorAll(".translation-formula-number");
  expect([...numbers].map((n) => n.textContent)).toEqual(["{B5}"]);
  expect(host.querySelector(".katex-display")?.textContent).not.toContain("B5");
});

it("replaces the formula image placeholder when an asynchronous result arrives", async () => {
  const block = { ...base, label: "display_formula" };
  await render(
    block,
    {
      blockId: block.id,
      sourceHash: "formula",
      status: "running",
      sentences: [],
    },
    "(6)",
  );
  expect(host.querySelector(".translation-formula-row img")).not.toBeNull();
  expect(host.textContent).toContain("公式识别中");
  await render(
    block,
    {
      blockId: block.id,
      sourceHash: "formula",
      status: "complete",
      sentences: [],
      formulaMarkdown: "$$x=1$$",
    },
    "(6)",
  );
  expect(host.querySelector(".translation-formula-row .katex")).not.toBeNull();
  expect(host.querySelector(".translation-formula-row img")).toBeNull();
  expect(host.textContent).not.toContain("公式识别中");
  expect(host.querySelector(".translation-formula-number")?.textContent).toBe(
    "(6)",
  );
});
it("retains the placeholder and exposes an independent retry after failure", async () => {
  const retry = vi.fn();
  await act(async () =>
    root.render(
      <TranslationText
        block={{ ...base, label: "display_formula" }}
        translation={{
          blockId: base.id,
          sourceHash: "formula",
          status: "failed",
          sentences: [],
          error: "图片识别失败",
        }}
        documentId="doc"
        retry={retry}
      />,
    ),
  );
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.textContent).toContain("图片识别失败");
  await act(async () => host.querySelector("button")?.click());
  expect(retry).toHaveBeenCalledOnce();
});
it.each(["text", "display_formula"])(
  "retains the previous %s result with a visible error and retry after replacement fails",
  async (label) => {
    const retry = vi.fn();
    const previous: TranslationBlock = {
      blockId: base.id,
      sourceHash: "previous",
      status: "failed",
      sentences:
        label === "text" ? [{ source: "Original", target: "旧译文" }] : [],
      formulaMarkdown: label === "display_formula" ? "$$x=1$$" : undefined,
      error: "重译失败",
    };
    await act(async () =>
      root.render(
        <TranslationText
          block={{
            ...base,
            label,
            image: label === "text" ? undefined : base.image,
          }}
          translation={previous}
          documentId="doc"
          retry={retry}
        />,
      ),
    );
    if (label === "text") {
      expect(
        host.querySelector(".translation-sentences")?.textContent,
      ).toContain("旧译文");
    } else {
      expect(host.querySelector(".katex")).not.toBeNull();
    }
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "重译失败",
    );
    const button = host.querySelector<HTMLButtonElement>(
      `button[aria-label="${label === "text" ? "重新翻译此段" : "重试公式"}"]`,
    );
    expect(button).toBeTruthy();
    await act(async () => button!.click());
    expect(retry).toHaveBeenCalledOnce();
  },
);

it("replaces a loaded layout crop with a display-sized render", async () => {
  vi.stubGlobal("devicePixelRatio", 2);
  const renderImage = vi.fn(async () => "blob:sharp");
  await act(async () =>
    root.render(
      <TranslationText
        block={base}
        documentId="doc"
        retry={() => {}}
        renderImage={renderImage}
      />,
    ),
  );
  const image = host.querySelector("img")!;
  expect(image.getAttribute("src")).toContain("assets/p1-b1.png");
  Object.defineProperty(image, "naturalWidth", { value: 480 });
  Object.defineProperty(image, "clientWidth", { value: 300 });
  await act(async () => {
    image.dispatchEvent(new Event("load"));
  });
  expect(renderImage).toHaveBeenCalledWith("p1-b1", 600);
  expect(image.getAttribute("src")).toBe("blob:sharp");
  // Keeps the crop's layout width so small figures are not enlarged.
  expect(image.getAttribute("width")).toBe("480");
  await act(async () => {
    image.dispatchEvent(new Event("load"));
  });
  expect(renderImage).toHaveBeenCalledTimes(1);
});

it("replaces an old sharp image after a full layout reparse", async () => {
  const renderImage = vi.fn(async () => "blob:old-sharp");
  const draw = async (image: string) =>
    act(async () =>
      root.render(
        <TranslationText
          block={{ ...base, image }}
          documentId="doc"
          retry={() => {}}
          renderImage={renderImage}
        />,
      ),
    );
  await draw("assets/p1-b1.png");
  const old = host.querySelector("img")!;
  Object.defineProperty(old, "naturalWidth", { value: 480 });
  await act(async () => old.dispatchEvent(new Event("load")));
  expect(old.getAttribute("src")).toBe("blob:old-sharp");
  await draw("assets/0123456789abcdef0123456789abcdef_p1-b1.png");
  const image = host.querySelector("img")!;
  expect(image).not.toBe(old);
  expect(image.getAttribute("src")).toContain(
    "?v=assets%2F0123456789abcdef0123456789abcdef_p1-b1.png",
  );
});

it("renders the image again after the reading theme changes", async () => {
  const renderImage = vi.fn(async () => "blob:sharp");
  const draw = async (imageTheme: string) =>
    act(async () =>
      root.render(
        <TranslationText
          block={base}
          documentId="doc"
          retry={() => {}}
          renderImage={renderImage}
          imageTheme={imageTheme}
        />,
      ),
    );
  await draw("light");
  const original = host.querySelector("img")!;
  Object.defineProperty(original, "naturalWidth", { value: 480 });
  await act(async () => original.dispatchEvent(new Event("load")));
  await draw("dark:soft");
  const dark = host.querySelector("img")!;
  expect(dark).not.toBe(original);
  Object.defineProperty(dark, "naturalWidth", { value: 480 });
  await act(async () => dark.dispatchEvent(new Event("load")));
  expect(renderImage).toHaveBeenCalledTimes(2);
});

const paragraph: PDFBlock = { ...base, label: "text", image: undefined };
const mismatch = "重新解析后匹配错误，需要重新翻译";
it.each([
  ["a PDF paragraph", paragraph, "重新翻译此段"],
  ["an image formula", { ...base, label: "display_formula" }, "重试公式"],
  [
    "an EPUB paragraph",
    {
      id: "e-0123",
      label: "text",
      text: "An EPUB paragraph.",
      location: { type: "epub", href: "c1.xhtml" },
    },
    "重新翻译此段",
  ],
] as const)(
  "shows the reparse mismatch error for %s instead of a running placeholder",
  async (_, block, label) => {
    const retry = vi.fn();
    await act(async () =>
      root.render(
        <TranslationText
          block={block}
          translation={{
            blockId: block.id,
            sourceHash: "new",
            status: "failed",
            sentences: [],
            error: mismatch,
          }}
          documentId="doc"
          retry={retry}
        />,
      ),
    );
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      mismatch,
    );
    expect(host.textContent).not.toMatch(/翻译中|公式识别中/);
    // The action is an icon in the paragraph's capsule, named by its label.
    const button = host.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe(label);
    expect(button.textContent).toBe("");
    await act(async () => button.click());
    expect(retry).toHaveBeenCalledOnce();
  },
);

const complete: TranslationBlock = {
  blockId: paragraph.id,
  sourceHash: "h",
  status: "complete",
  sentences: [{ source: "A sentence.", target: "一句话。" }],
};
it("offers a completed paragraph's retranslation outside its selectable text", async () => {
  const retry = vi.fn();
  await act(async () =>
    root.render(
      <TranslationText
        block={paragraph}
        translation={complete}
        documentId="doc"
        retry={retry}
        markTranslation
      />,
    ),
  );
  const button = host.querySelector<HTMLElement>(
    'button[aria-label="重新翻译此段"]',
  )!;
  expect(button.closest(".translation-sentences")).toBeNull();
  expect(host.querySelector("[data-translation-block]")?.textContent).toBe(
    "一句话。",
  );
  await act(async () => button.click());
  expect(retry).toHaveBeenCalledOnce();
});

it("hides translation actions in source-only reflow", async () => {
  await act(async () =>
    root.render(
      <TranslationText
        block={paragraph}
        translation={complete}
        documentId="doc"
        retry={() => {}}
        source={<p>A sentence.</p>}
        showTranslation={false}
      />,
    ),
  );
  expect(host.textContent).toBe("A sentence.");
  expect(host.querySelector("button")).toBeNull();
});

it.each([
  [true, "翻译此段"],
  [false, undefined],
])(
  "lets a pending paragraph be requested only while paused (%s)",
  async (paused, label) => {
    const retry = vi.fn();
    await act(async () =>
      root.render(
        <TranslationText
          block={paragraph}
          translation={{ ...complete, status: "pending", sentences: [] }}
          documentId="doc"
          retry={retry}
          paused={paused}
        />,
      ),
    );
    const button = host.querySelector("button");
    expect(button?.getAttribute("aria-label") ?? undefined).toBe(label);
    await act(async () => button?.click());
    expect(retry).toHaveBeenCalledTimes(paused ? 1 : 0);
  },
);

const tableMarkdown = "| Model | BLEU |\n| --- | --- |\n| Base | 27.3 |\n";
async function renderTable(
  block: PDFBlock,
  translation: TranslationBlock,
  retry = () => {},
) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  await act(async () =>
    root.render(
      <TranslationText
        block={block}
        translation={translation}
        documentId="doc"
        retry={retry}
      />,
    ),
  );
  await vi.waitFor(() =>
    expect(host.querySelector(".translation-table table, img")).not.toBeNull(),
  );
}

it("replaces a captioned table image with its Markdown table and keeps the caption", async () => {
  await renderTable(
    { ...base, caption: "Table 2. Results." },
    {
      blockId: base.id,
      sourceHash: "caption",
      status: "complete",
      sentences: [{ source: "Table 2. Results.", target: "表 2. 结果。" }],
      table: { source: "image", status: "complete", markdown: tableMarkdown },
    },
  );
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector(".translation-table td")?.textContent).toBe("Base");
  expect(host.textContent).toContain("表 2. 结果。");
  expect(host.querySelectorAll('[role="separator"]')).toHaveLength(2);
});

it("keeps a captioned table's conversion status apart from its caption", async () => {
  const retry = vi.fn();
  await renderTable(
    { ...base, caption: "Table 2. Results." },
    {
      blockId: base.id,
      sourceHash: "caption",
      status: "complete",
      sentences: [{ source: "Table 2. Results.", target: "表 2. 结果。" }],
      table: { source: "image", status: "failed", error: "表格识别失败" },
    },
    retry,
  );
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.textContent).toContain("表 2. 结果。");
  expect(host.textContent).toContain("表格识别失败");
  const button = host.querySelector<HTMLButtonElement>(
    'button[aria-label="重试表格"]',
  );
  await act(async () => button?.click());
  expect(retry).toHaveBeenCalledOnce();
});

it.each([
  ["pending", "表格识别中…", undefined],
  ["idle", "", "识别表格"],
] as const)(
  "shows a captionless %s table by its record status",
  async (status, text, button) => {
    await renderTable(base, {
      blockId: base.id,
      sourceHash: "image",
      status,
      sentences: [],
      table: { source: "image" },
    });
    expect(host.querySelector("img")).not.toBeNull();
    expect(host.querySelector(".translation-table-status")?.textContent).toBe(
      text || undefined,
    );
    expect(host.querySelector(`button[aria-label="识别表格"]`) !== null).toBe(
      !!button,
    );
  },
);

it("resizes one table column from its handle", async () => {
  await renderTable(base, {
    blockId: base.id,
    sourceHash: "image",
    status: "complete",
    sentences: [],
    table: { source: "image", markdown: tableMarkdown },
  });
  const cells = host.querySelectorAll<HTMLElement>("tr:first-child > *");
  cells.forEach((cell, i) => {
    cell.getBoundingClientRect = () =>
      ({ width: 100 + i * 20, right: 100 * (i + 1) }) as DOMRect;
  });
  const handle = host.querySelector<HTMLElement>('[role="separator"]')!;
  await act(async () =>
    handle.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  const cols = [...host.querySelectorAll("col")].map((col) => col.style.width);
  expect(cols).toEqual(["116px", "120px"]);
  expect(host.querySelector("table")?.style.tableLayout).toBe("fixed");
  expect(host.querySelector("table")?.hasAttribute("data-resized")).toBe(true);
});

it.each([
  [
    "complete",
    { source: "image", status: "complete", markdown: tableMarkdown },
  ],
  ["failed", { source: "image", status: "failed", error: "表格识别失败" }],
] as const)(
  "shows the %s table's original image when tables show originals",
  async (_, table) => {
    await act(async () =>
      root.render(
        <TranslationText
          block={{ ...base, caption: "Table 2. Results." }}
          translation={{
            blockId: base.id,
            sourceHash: "caption",
            status: "complete",
            sentences: [
              { source: "Table 2. Results.", target: "表 2. 结果。" },
            ],
            table,
          }}
          documentId="doc"
          retry={() => {}}
          tableOriginal
        />,
      ),
    );
    expect(host.querySelector("img")).not.toBeNull();
    expect(host.querySelector(".translation-table")).toBeNull();
    expect(host.querySelector(".translation-table-status")).toBeNull();
    expect(host.querySelector('button[aria-label="重试表格"]')).toBeNull();
    expect(host.textContent).toContain("表 2. 结果。");
  },
);

it.each([
  ["complete", "$$\nx=1\n\\tag*{(3)}\n$$\n"],
  ["failed", undefined],
] as const)(
  "shows the %s formula's original image when formulas show originals",
  async (status, formulaMarkdown) => {
    await act(async () =>
      root.render(
        <TranslationText
          block={{ ...base, label: "display_formula" }}
          translation={{
            blockId: base.id,
            sourceHash: "formula",
            status,
            sentences: [],
            formulaMarkdown,
            error: status === "failed" ? "公式识别失败" : undefined,
          }}
          documentId="doc"
          formulaNumber="(9)"
          retry={() => {}}
          formulaOriginal
        />,
      ),
    );
    expect(host.querySelector("img")).not.toBeNull();
    expect(host.querySelector(".katex")).toBeNull();
    expect(host.textContent).not.toContain("公式识别失败");
    expect(host.querySelector('button[aria-label="重试公式"]')).toBeNull();
    expect(host.textContent).toContain(status === "complete" ? "(3)" : "(9)");
  },
);

it("applies PDF emphasis without changing saved text, math, and citation anchors", async () => {
  const target = "由深度图 $D_i$ 推导出坐标 [25]。";
  const translation: TranslationBlock = {
    blockId: base.id,
    sourceHash: "hash",
    status: "complete",
    sentences: [{ source: "The depth map yields coordinates.", target }],
  };
  const start = target.indexOf("深度图");
  const draw = async (bold: boolean) => {
    await act(async () =>
      root.render(
        <TranslationText
          block={{ ...base, label: "text", image: undefined }}
          documentId="doc"
          translation={translation}
          emphasis={
            bold ? [[{ start, end: start + "深度图".length }]] : undefined
          }
          retry={() => {}}
          onCitation={() => {}}
        />,
      ),
    );
    const sentence = host.querySelector('[data-sentence="0"]')!;
    return {
      text: sentence.textContent,
      math: sentence.querySelector(".katex")?.textContent,
      citation: sentence.querySelector("a")?.getAttribute("href"),
      emphasis: [...sentence.querySelectorAll("strong")].map(
        (item) => item.textContent,
      ),
    };
  };
  const before = await draw(false);
  expect(before.math).toBeTruthy();
  expect(before.citation).toBeTruthy();
  expect(before.emphasis).toEqual([]);
  expect(await draw(true)).toEqual({ ...before, emphasis: ["深度图"] });
  expect(await draw(false)).toEqual(before);
  expect(translation.sentences[0].target).toBe(target);
});

it.each(["Figure 3", "Figure [3]"])(
  "preserves the %s link when its prefix is emphasized",
  async (label) => {
    const target = "See " + label + " and the depth map.";
    const start = target.indexOf("depth map");
    const translation: TranslationBlock = {
      blockId: base.id,
      sourceHash: "hash",
      status: "complete",
      sentences: [{ source: target, target }],
    };
    await act(async () =>
      root.render(
        <TranslationText
          block={{ ...base, label: "text", image: undefined }}
          translation={translation}
          documentId="doc"
          retry={() => {}}
          onCitation={() => {}}
          emphasis={[
            [
              { start: 4, end: 10 },
              { start, end: start + 9 },
            ],
          ]}
        />,
      ),
    );
    const sentence = host.querySelector('[data-sentence="0"]')!;
    const link = sentence.querySelector("a");
    expect(link?.textContent).toBe(label);
    expect(decodeURIComponent(link?.getAttribute("href") ?? "")).toContain(
      "figure:3",
    );
    expect(sentence.querySelector("strong")?.textContent).toBe("depth map");
    expect(sentence.textContent).toBe(target);
  },
);
