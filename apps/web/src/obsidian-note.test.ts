import { describe, expect, it } from "vitest";
import {
  buildNoteAssetUrl,
  hasObsidianSyntax,
  isSafeHttpUrl,
  normalizeMarkdownTables,
  parseObsidianFrontmatter,
  parseWikilink,
  parseWikilinkImage,
  sanitizeNoteAssetPath,
  splitDetailsBlocks,
} from "./obsidian-note";

describe("parseObsidianFrontmatter", () => {
  it("parses paper-to-obsidian frontmatter scalars, arrays, booleans, nulls, and comments", () => {
    const markdown = [
      "---",
      "type: source",
      'source_id: "arxiv-2603-99999-sample-paper"',
      'title: "SamplePaper: A Study of Example Models"',
      "aliases:",
      '  - "SamplePaper"',
      "  - SP26",
      'venue: "Example Conference 2026" # inline comment',
      "year: 2026",
      'url: "https://arxiv.org/abs/2603.99999"',
      'code: ""',
      "projects: [example-project, reading-notes]",
      "tags:",
      "  - 论文笔记",
      "  - example-model",
      "explored: false",
      "verified: true",
      "---",
      "",
      "> [!abstract] 一屏看懂",
      "> **一句话**：测试",
    ].join("\n");

    const parsed = parseObsidianFrontmatter(markdown);
    expect(parsed.frontmatter).toEqual([
      { key: "type", value: "source" },
      { key: "source_id", value: "arxiv-2603-99999-sample-paper" },
      { key: "title", value: "SamplePaper: A Study of Example Models" },
      { key: "aliases", value: ["SamplePaper", "SP26"] },
      { key: "venue", value: "Example Conference 2026" },
      { key: "year", value: 2026 },
      { key: "url", value: "https://arxiv.org/abs/2603.99999" },
      { key: "code", value: null },
      { key: "projects", value: ["example-project", "reading-notes"] },
      { key: "tags", value: ["论文笔记", "example-model"] },
      { key: "explored", value: false },
      { key: "verified", value: true },
    ]);
    expect(parsed.body).toBe("> [!abstract] 一屏看懂\n> **一句话**：测试");
  });

  it("handles UTF-8 BOM, CRLF line endings, empty arrays, and folded block scalars", () => {
    const markdown =
      "\uFEFF---\r\ntldr: >-\r\n  First line\r\n  second line\r\nprojects: []\r\n---\r\n# Body";
    const parsed = parseObsidianFrontmatter(markdown);
    expect(parsed.frontmatter).toEqual([
      { key: "tldr", value: "First line second line" },
      { key: "projects", value: [] },
    ]);
    expect(parsed.body).toBe("# Body");
  });

  it("does not misparse unclosed fences or markdown horizontal rules as frontmatter", () => {
    const hrDoc = "---\nHello world paragraph\n---\nMore text";
    expect(parseObsidianFrontmatter(hrDoc)).toEqual({
      frontmatter: null,
      body: hrDoc,
    });

    const unclosed = "---\ntitle: Oops\nno closing fence";
    expect(parseObsidianFrontmatter(unclosed)).toEqual({
      frontmatter: null,
      body: unclosed,
    });
  });
});

describe("sanitizeNoteAssetPath & buildNoteAssetUrl", () => {
  it("normalizes valid relative asset paths and builds same-origin API URLs", () => {
    expect(sanitizeNoteAssetPath("figures/fig_01.png")).toBe(
      "figures/fig_01.png",
    );
    expect(sanitizeNoteAssetPath("./figures/fig 01.png#center")).toBe(
      "figures/fig 01.png",
    );
    expect(sanitizeNoteAssetPath("images/结构图.webp")).toBe(
      "images/结构图.webp",
    );
    expect(buildNoteAssetUrl("doc-1", "figures/fig_01.png")).toBe(
      "/api/documents/doc-1/note-assets?path=figures%2Ffig_01.png",
    );
    expect(buildNoteAssetUrl("doc-1", "figures/fig%2001.png")).toBe(
      "/api/documents/doc-1/note-assets?path=figures%2Ffig%2001.png",
    );
    expect(sanitizeNoteAssetPath("images/%E7%BB%93%E6%9E%84.png")).toBe(
      "images/结构.png",
    );
    expect(sanitizeNoteAssetPath("figures/fig%252001.png")).toBe(
      "figures/fig%2001.png",
    );
  });

  it.each([
    "",
    "   ",
    "../secret.png",
    "figures/../../etc/passwd",
    "..\\secret.png",
    "%2e%2e%2fsecret.png",
    "%252e%252e/secret.png",
    "/etc/passwd",
    "~/secret.png",
    "//evil.example/a.png",
    "javascript:alert(1)",
    "http://evil.example/a.png",
    "https://evil.example/a.png",
    "data:image/svg+xml,<svg/>",
    "file:///etc/passwd",
    "figures/fig_01.png?token=leak",
    "figures/fig\u0000.png",
  ])("rejects unsafe asset path %j", (unsafePath) => {
    expect(sanitizeNoteAssetPath(unsafePath)).toBeNull();
    expect(buildNoteAssetUrl("doc-1", unsafePath)).toBeNull();
  });
});

describe("isSafeHttpUrl", () => {
  it("accepts http and https URLs only", () => {
    expect(isSafeHttpUrl("https://arxiv.org/abs/2603.99999")).toBe(true);
    expect(isSafeHttpUrl("http://localhost:8080/paper")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(
      false,
    );
    expect(isSafeHttpUrl("file:///test/library/paper.pdf")).toBe(false);
    expect(isSafeHttpUrl("not-a-url")).toBe(false);
  });
});

describe("parseWikilinkImage & parseWikilink", () => {
  it("parses Obsidian image embeds with optional width, height, and alt text", () => {
    expect(parseWikilinkImage("figures/fig_01.png|620")).toEqual({
      target: "figures/fig_01.png",
      alt: "",
      width: 620,
      height: undefined,
      isImage: true,
    });
    expect(parseWikilinkImage("figures/fig_02.webp|架构图|480x320")).toEqual({
      target: "figures/fig_02.webp",
      alt: "架构图",
      width: 480,
      height: 320,
      isImage: true,
    });
    expect(parseWikilinkImage("other-note|别名")).toEqual({
      target: "other-note",
      alt: "别名",
      width: undefined,
      height: undefined,
      isImage: false,
    });
  });

  it("parses double-bracket wikilinks with optional aliases", () => {
    expect(parseWikilink("arxiv-2603-99999-sample-paper")).toEqual({
      target: "arxiv-2603-99999-sample-paper",
      label: "arxiv-2603-99999-sample-paper",
    });
    expect(parseWikilink("arxiv-2603-99999-sample-paper|SamplePaper")).toEqual({
      target: "arxiv-2603-99999-sample-paper",
      label: "SamplePaper",
    });
  });
});

describe("normalizeMarkdownTables", () => {
  it("inserts a blank line when a GFM table immediately follows a callout label", () => {
    const raw = [
      "> [!abstract] 一屏看懂",
      "> **证据**：",
      "> | 指标 | Ours | Baseline |",
      "> |---|---:|---:|",
      "> | Success ↑ | 80.0 | 70.0 |",
    ].join("\n");

    const normalized = normalizeMarkdownTables(raw);
    expect(normalized).toBe(
      [
        "> [!abstract] 一屏看懂",
        "> **证据**：",
        ">",
        "> | 指标 | Ours | Baseline |",
        "> |---|---:|---:|",
        "> | Success ↑ | 80.0 | 70.0 |",
      ].join("\n"),
    );
  });

  it("does not alter pipes inside fenced code blocks", () => {
    const raw = [
      "```markdown",
      "> **证据**：",
      "> | A | B |",
      "> |---|---|",
      "```",
    ].join("\n");
    expect(normalizeMarkdownTables(raw)).toBe(raw);
  });
});

describe("splitDetailsBlocks", () => {
  it("extracts details/summary blocks safely while stripping untrusted HTML attributes", () => {
    const raw = [
      "## 十、档案",
      "",
      '<details onclick="alert(1)">',
      "<summary><img src=x onerror=alert(1)>展开：方法细节 / 公式推导</summary>",
      "",
      "### 方法细节",
      "公式 $\\mathcal{L}_1$",
      "",
      "</details>",
    ].join("\n");

    const blocks = splitDetailsBlocks(raw);
    expect(blocks).toEqual([
      { type: "markdown", content: "## 十、档案\n" },
      {
        type: "details",
        open: false,
        summary: "展开：方法细节 / 公式推导",
        children: [
          {
            type: "markdown",
            content: "### 方法细节\n公式 $\\mathcal{L}_1$\n",
          },
        ],
      },
    ]);
  });

  it("preserves open attribute and ignores details tags inside code fences", () => {
    const raw = [
      "```html",
      "<details><summary>code</summary></details>",
      "```",
      "<details open>",
      "<summary>默认展开</summary>",
      "正文",
      "</details>",
    ].join("\n");

    const blocks = splitDetailsBlocks(raw);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe("markdown");
    expect(blocks[1]).toMatchObject({
      type: "details",
      open: true,
      summary: "默认展开",
    });
  });
});

describe("hasObsidianSyntax", () => {
  it("detects Obsidian-specific features without triggering on plain NeoRead notes", () => {
    expect(hasObsidianSyntax("---\ntype: source\n---\nBody")).toBe(true);
    expect(hasObsidianSyntax("> [!abstract] 一屏看懂\n> 内容")).toBe(true);
    expect(hasObsidianSyntax("![[figures/fig_01.png|620]]")).toBe(true);
    expect(hasObsidianSyntax("参考 [[arxiv-2603-99999-sample-paper]]")).toBe(true);
    expect(
      hasObsidianSyntax("<details>\n<summary>档案</summary>\n</details>"),
    ).toBe(true);
    expect(hasObsidianSyntax("```mermaid\nflowchart LR\nA-->B\n```")).toBe(
      true,
    );

    expect(hasObsidianSyntax("original")).toBe(false);
    expect(hasObsidianSyntax("##  Original\n\n* list\n\n$x_{1}$\n")).toBe(
      false,
    );
    expect(
      hasObsidianSyntax("before\n\n<div data-x=old>keep this</div>\n\nafter"),
    ).toBe(false);
    expect(hasObsidianSyntax("`[[not-a-wikilink]]`")).toBe(false);
  });
});
