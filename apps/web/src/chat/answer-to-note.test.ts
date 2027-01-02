// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Message, TOCItem, ToolActivity } from "@neoread/core";
import { formatAnswerForPaperNote } from "./answer-to-note";

const DOC_A = "a".repeat(32);
const DOC_B = "b".repeat(32);
const ANN_1 = "c".repeat(32);

describe("formatAnswerForPaperNote", () => {
  it("converts known PDF citations into clickable neoread links and deduplicates same-page groups", () => {
    const message: Pick<Message, "documentId" | "content" | "references"> = {
      documentId: DOC_A,
      content:
        "核心结论见 [S1][S2]，实验对比见【S2, S3】和 (p5-b2)，标记形式 citeS1。",
      references: [
        {
          sourceId: "S1",
          text: "excerpt 1",
          location: { type: "pdf", page: 3 },
          kind: "section",
        },
        {
          sourceId: "S2",
          text: "excerpt 2",
          location: { type: "pdf", page: 3 },
          kind: "selection",
        },
        {
          sourceId: "S3",
          text: "excerpt 3",
          location: { type: "pdf", page: 7 },
          kind: "section",
        },
        {
          blockId: "p5-b2",
          text: "excerpt 4",
          location: { type: "pdf", page: 5 },
          kind: "section",
        },
      ],
    };

    const output = formatAnswerForPaperNote(message);
    expect(output).toBe(
      `核心结论见 [第 3 页](neoread://open?id=${DOC_A}&page=3)，` +
        `实验对比见[第 3 页](neoread://open?id=${DOC_A}&page=3)、[第 7 页](neoread://open?id=${DOC_A}&page=7)` +
        `和 [第 5 页](neoread://open?id=${DOC_A}&page=5)，` +
        `标记形式 [第 3 页](neoread://open?id=${DOC_A}&page=3)。`,
    );
  });

  it("uses EPUB chapter labels from TOC, keeps EPUB chapter/block hrefs, and resolves cross-library R citations", () => {
    const toc: TOCItem[] = [
      {
        id: "toc-3",
        label: "第三章 并发控制",
        location: { type: "epub", href: "ch3.xhtml", progression: 0 },
        children: [],
      },
    ];
    const tools: ToolActivity[] = [
      {
        id: "t1",
        kind: "tool",
        tool: "library_read",
        title: "读取文档",
        status: "completed",
        startedAt: "2026-01-01T00:00:00Z",
        resources: [
          {
            id: "R1",
            kind: "passage",
            documentId: DOC_B,
            title: "Graph [2025]",
            label: "第 12 页",
            page: 12,
          },
          {
            id: "R2",
            kind: "annotation",
            documentId: DOC_A,
            title: "Current Book",
            label: "关键批注",
            annotationId: ANN_1,
            page: 4,
          },
          {
            id: "R3",
            kind: "passage",
            documentId: DOC_B,
            title: "Distributed Systems",
            label: "第五章",
            href: "OEBPS/ch5(1).xhtml",
            blockId: "ch5-b2",
          },
        ],
      },
    ];
    const message: Pick<Message, "documentId" | "content" | "references"> = {
      documentId: DOC_A,
      content: "本章讨论见 [S1]，外部参考 [R1]、[R3] 与本人批注 [R2]。",
      references: [
        {
          sourceId: "S1",
          text: "epub passage",
          location: {
            type: "epub",
            href: "ch3.xhtml#p1",
            blockId: "ch3-b7",
            progression: 0.2,
          },
          kind: "section",
        },
      ],
    };

    const output = formatAnswerForPaperNote(message, {
      targetDocumentId: DOC_A,
      toc,
      tools,
    });
    expect(output).toBe(
      `本章讨论见 [第三章 并发控制](neoread://open?id=${DOC_A}&href=ch3.xhtml%23p1&block=ch3-b7)，` +
        `外部参考 [Graph \\[2025\\] · 第 12 页](neoread://open?id=${DOC_B}&page=12)、` +
        `[Distributed Systems · 第五章](neoread://open?id=${DOC_B}&href=OEBPS%2Fch5%281%29.xhtml&block=ch5-b2) ` +
        `与本人批注 [第 4 页](neoread://open?id=${DOC_A}&annotation=${ANN_1}&page=4)。`,
    );
  });

  it("preserves Mermaid/SVG fences, inline code, math, existing links, and unknown brackets verbatim", () => {
    const message: Pick<Message, "documentId" | "content" | "references"> = {
      documentId: DOC_A,
      content: [
        "正文结论 [S1] 与普通说明 (well-known) 及未知引用 [S9] 和编号 [1]。\r",
        "行内代码 `[S1]`，行内公式 $x[S1] + y$，金额 \\$50 与引用 [S1]。\r",
        "保留链接 [S1](https://example.com) 与图片 ![图 [S1]](assets/a.png)。\r",
        "[S1]: https://ref.example.com\r",
        "$$\r",
        "f(x) = [S1]\r",
        "$$\r",
        "```mermaid\r",
        'graph TD\r',
        '  A["节点 [S1]"] --> B\r',
        "```\r",
        "~~~svg\r",
        "<svg><text>[S1]</text></svg>\r",
        "~~~",
      ].join("\n"),
      references: [
        {
          sourceId: "S1",
          text: "text",
          location: { type: "pdf", page: 2 },
          kind: "section",
        },
      ],
    };

    const link = `[第 2 页](neoread://open?id=${DOC_A}&page=2)`;
    expect(formatAnswerForPaperNote(message)).toBe(
      [
        `正文结论 ${link} 与普通说明 (well-known) 及未知引用 [S9] 和编号 [1]。`,
        `行内代码 \`[S1]\`，行内公式 $x[S1] + y$，金额 \\$50 与引用 ${link}。`,
        "保留链接 [S1](https://example.com) 与图片 ![图 [S1]](assets/a.png)。",
        "[S1]: https://ref.example.com",
        "$$",
        "f(x) = [S1]",
        "$$",
        "```mermaid",
        "graph TD",
        '  A["节点 [S1]"] --> B',
        "```",
        "~~~svg",
        "<svg><text>[S1]</text></svg>",
        "~~~",
      ].join("\n"),
    );
  });

  it("falls back to readable labels without invalid neoread links for non-hex document IDs", () => {
    const output = formatAnswerForPaperNote({
      documentId: "short-doc-id",
      content: "参见 [S1]",
      references: [
        {
          sourceId: "S1",
          text: "text",
          location: { type: "pdf", page: 6 },
          kind: "section",
        },
      ],
    });
    expect(output).toBe("参见 [第 6 页]");
  });
});
