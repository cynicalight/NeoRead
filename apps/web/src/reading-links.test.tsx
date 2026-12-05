// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageMarkdown } from "./chat/MessageMarkdown";
import type { Root } from "mdast";
import {
  ReadingLinkNavigation,
  readingLinkTokens,
  remarkReadingCitations,
  sourceCitationLabel,
} from "./reading-links";
import { ReflowSource } from "./translation/TranslationText";
import { installPDFExternalLinks } from "./readers/pdf-external-links";
vi.mock("./chat/clipboard", () => ({ copyText: vi.fn(async () => true) }));

it("recovers translated author names from aligned source citations and preserves ambiguous years", () => {
  expect(
    sourceCitationLabel(
      "Wan et al. (2025) trained this model.",
      "author:万:2025",
    ),
  ).toBe("author:Wan:2025");
  expect(
    sourceCitationLabel(
      "Wan et al. (2025); Wang et al. (2025).",
      "author:万:2025",
    ),
  ).toBe("author:万:2025");
  expect(
    sourceCitationLabel(
      "Wan et al. (2025); Wang et al. (2025).",
      "author:Wan:2025",
    ),
  ).toBe("author:Wan:2025");
  expect(sourceCitationLabel("Wan et al. (2025)", "6")).toBe("6");
});

it("links author-year citations in source and translated prose while preserving spelling", () => {
  for (const [value, labels] of [
    ["(Wan et al., 2025)", ["author:Wan:2025"]],
    ["（Wan 等人，2025）", ["author:Wan:2025"]],
    ["（万等人，2025）", ["author:万:2025"]],
    ["(Smith, 2024; Wang, 2025)", ["author:Smith:2024", "author:Wang:2025"]],
    ["See ImageNet, 2025 examples; Smith (2025 samples).", []],
    ["(Smith, 20250)", []],
    ["Smith, Jones, and Brown (2025)", ["author-list:Smith,Jones,Brown:2025"]],
    ["Smith, Jones and Brown (2025)", ["author-list:Smith,Jones,Brown:2025"]],
    [
      "(Smith, Jones, Brown, & Li, 2024b)",
      ["author-list:Smith,Jones,Brown,Li:2024b"],
    ],
    [
      "Notably, Smith and Jones (2025).",
      ["author-list:Notably,Smith,Jones:2025"],
    ],
    [
      "Indeed, Smith, Jones, and Brown (2025).",
      ["author-list:Indeed,Smith,Jones,Brown:2025"],
    ],
    [
      "Smith and Jones (2024a); Wang & Li (2025).",
      ["author:Smith:2024a", "author:Wang:2025"],
    ],
    [
      "See [3, 5] and Vaswani et al. (2017).",
      ["3", "5", "author:Vaswani:2017"],
    ],
  ] as [string, string[]][]) {
    const tokens = readingLinkTokens(value);
    expect(tokens.map((t) => t.text).join("")).toBe(value);
    expect(tokens.flatMap((t) => (t.label ? [t.label] : []))).toEqual(labels);
  }
});

it("links translated author-year citations in Markdown while keeping code and existing links intact", async () => {
  const navigate = vi.fn();
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ReadingLinkNavigation.Provider value={navigate}>
          <MessageMarkdown
            content="见（Wan 等人，2025），`Smith (2024)`。[Wang (2023)](https://example.com)"
            citationBlockId="p1-b1"
          />
        </ReadingLinkNavigation.Provider>,
      ),
    );
    const links = host.querySelectorAll<HTMLAnchorElement>(
      'a[href^="#neoread-citation?"]',
    );
    expect(links).toHaveLength(1);
    links[0].click();
    expect(navigate).toHaveBeenCalledWith("p1-b1", "author:Wan:2025");
    expect(host.querySelector("code")?.textContent).toBe("Smith (2024)");
  } finally {
    await act(async () => root.unmount());
  }
});
const openExternal = vi.fn(async () => {});
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(window, "neoreadDesktop", {
    configurable: true,
    value: { openExternal },
  });
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  host.remove();
  Object.defineProperty(window, "neoreadDesktop", {
    configurable: true,
    value: undefined,
  });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it("opens translated links in the system browser and routes citations without touching inline code", async () => {
  const navigate = vi.fn();
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ReadingLinkNavigation.Provider value={navigate}>
          <MessageMarkdown
            content="见 [6, 7]。`[8]` [项目](https://example.com/。)"
            citationBlockId="p1-b1"
          />
        </ReadingLinkNavigation.Provider>,
      ),
    );
    const external = host.querySelector<HTMLAnchorElement>(
      'a[href="https://example.com/"]',
    )!;
    expect(external).toBeTruthy();
    external.click();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/",
    );
    const citations = host.querySelectorAll<HTMLAnchorElement>(
      'a[href^="#neoread-citation?"]',
    );
    expect(citations).toHaveLength(2);
    citations[0].click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("p1-b1", "6");
    expect(host.querySelector("code")?.textContent).toBe("[8]");
  } finally {
    await act(async () => root.unmount());
  }
});
it("preserves current PDF.js internal links", async () => {
  host.innerHTML =
    '<div class="annotationLayer"><section><a href="https://example.com/">项目</a></section><section data-internal-link><a href="http://127.0.0.1/#cite.six">[6]</a></section></div>';
  let cleanup: (() => void) | undefined;
  try {
    await act(async () => {
      cleanup = installPDFExternalLinks(host);
    });
    host.querySelector<HTMLAnchorElement>("a")!.click();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/",
    );
    const internal = host.querySelector<HTMLAnchorElement>(
      "[data-internal-link] a",
    )!;
    const nativeClick = vi.fn((event: MouseEvent) => {
      expect(event.defaultPrevented).toBe(false);
      event.preventDefault();
    });
    internal.addEventListener("click", nativeClick);
    internal.click();
    expect(nativeClick).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => cleanup?.());
  }
});
it("renders citation-linked text containing inline math", async () => {
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MessageMarkdown
          content="延迟为 $O(n)$，见 [3]。"
          citationBlockId="p1-b1"
        />,
      ),
    );
    // The lazy formula renders its source as a fallback first.
    expect(host.textContent).toContain("O(n)");
    expect(host.querySelectorAll('a[href^="#neoread-citation?"]')).toHaveLength(
      1,
    );
  } finally {
    await act(async () => root.unmount());
  }
});

const paragraph = (...children: unknown[]) =>
  ({
    type: "root",
    children: [{ type: "paragraph", children }],
  }) as Root;
const run = (tree: Root) => {
  remarkReadingCitations({ blockId: "p1-b1" })(tree);
  return tree;
};
const plain = (node: unknown): string => {
  const n = node as { value?: string; children?: unknown[] };
  return n.value ?? n.children?.map(plain).join("") ?? "";
};
const citations = (node: unknown): string[] => {
  const n = node as { type: string; url?: string; children?: unknown[] };
  if (n.type === "link" && n.url?.startsWith("#neoread-citation?"))
    return [new URLSearchParams(n.url.split("?")[1]).get("label")!];
  return n.children?.flatMap(citations) ?? [];
};
it("expands citation ranges and keeps the written separators", () => {
  const tree = run(
    paragraph({ type: "text", value: "见 [3–5, 8] 与 [1，2]。" }),
  );
  expect(plain(tree)).toBe("见 [3, 4, 5, 8] 与 [1，2]。");
  expect(citations(tree)).toEqual(["3", "4", "5", "8", "1", "2"]);
});
it("links only the ends of descending or very long ranges", () => {
  const tree = run(paragraph({ type: "text", value: "[1-100] [9–7]" }));
  expect(plain(tree)).toBe("[1-100] [9–7]");
  expect(citations(tree)).toEqual(["1", "100", "9", "7"]);
});
it("finds citations inside emphasis but leaves math, code and links alone", () => {
  const math = { type: "inlineMath", value: "x_[1]" };
  const tree = run(
    paragraph(
      { type: "strong", children: [{ type: "text", value: "[2]" }] },
      math,
      { type: "inlineCode", value: "[8]" },
      {
        type: "link",
        url: "https://example.com",
        children: [{ type: "text", value: "[9]" }],
      },
    ),
  );
  expect(citations(tree)).toEqual(["2"]);
  expect(math).toEqual({ type: "inlineMath", value: "x_[1]" });
  expect(plain(tree)).toBe("[2]x_[1][8][9]");
});
it("leaves the tree unchanged without a source block", () => {
  const tree = paragraph({ type: "text", value: "[3]" });
  remarkReadingCitations({})(tree);
  expect(citations(tree)).toEqual([]);
});

it("keeps figure brackets distinct from bibliography citations", () => {
  const value = "如图三，Figure 3、figure[3] 和 Fig. 3(a)，参考文献 [3]。";
  const tree = run(paragraph({ type: "text", value }));
  expect(plain(tree)).toBe(value);
  expect(citations(tree)).toEqual([
    "figure:3",
    "figure:3",
    "figure:3",
    "figure:3",
    "3",
  ]);
});

it("renders bracketed figure references as one keyboard-accessible link", async () => {
  const navigate = vi.fn();
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ReadingLinkNavigation.Provider value={navigate}>
          <MessageMarkdown
            content="如图三，figure[3]，`Figure 4`，见 [3]。"
            citationBlockId="body"
          />
        </ReadingLinkNavigation.Provider>,
      ),
    );
    const links = host.querySelectorAll<HTMLAnchorElement>(
      'a[href^="#neoread-citation?"]',
    );
    expect(Array.from(links, (link) => link.textContent)).toEqual([
      "图三",
      "figure[3]",
      "3",
    ]);
    links[1].click();
    expect(navigate).toHaveBeenCalledWith("body", "figure:3");
  } finally {
    await act(async () => root.unmount());
  }
});

it("links citations and figures in reflowed source text without changing it", () => {
  const value = "As in [3–5, 8] and Fig. 2, see [12].";
  const tokens = readingLinkTokens(value);
  expect(tokens.map((t) => t.text).join("")).toBe(value);
  expect(tokens.filter((t) => t.label).map((t) => t.label)).toEqual([
    "3",
    "5",
    "8",
    "figure:2",
    "12",
  ]);
});

it("opens citations from reflowed source sentences", async () => {
  const visit = vi.fn();
  await act(async () =>
    createRoot(host).render(
      <ReflowSource
        block={{ id: "b1", label: "text", text: "Prior work [7] agrees." }}
        onCitation={visit}
      />,
    ),
  );
  const link = host.querySelector<HTMLAnchorElement>(
    'a[href^="#neoread-citation?"]',
  )!;
  expect(link.textContent).toBe("7");
  expect(host.querySelector(".reflow-source")?.textContent).toBe(
    "Prior work [7] agrees.",
  );
  link.click();
  expect(visit).toHaveBeenCalledWith("b1", "7");
});
it("shows a repaired reflow sentence as plain text that keeps its links", async () => {
  const visit = vi.fn();
  await act(async () =>
    createRoot(host).render(
      <ReflowSource
        block={{ id: "b1", label: "text", text: "Inter- national *work* [7]." }}
        translation={{
          blockId: "b1",
          sourceHash: "h",
          status: "complete",
          sentences: [
            {
              source: "International *work* [7].",
              anchor: "Inter- national *work* [7].",
              target: "国际工作 [7]。",
            },
          ],
        }}
        onCitation={visit}
      />,
    ),
  );
  const sentence = host.querySelector<HTMLElement>("[data-source-sentence]")!;
  expect(sentence.dataset.anchor).toBe("Inter- national *work* [7].");
  // Asterisks stay text rather than emphasis.
  expect(sentence.textContent).toBe("International *work* [7].");
  expect(sentence.querySelector("em")).toBeNull();
  host
    .querySelector<HTMLAnchorElement>('a[href^="#neoread-citation?"]')!
    .click();
  expect(visit).toHaveBeenCalledWith("b1", "7");
});
