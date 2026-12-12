// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import { ObsidianNotePreview } from "./ObsidianNotePreview";
import { PaperNote } from "./PaperNote";
import { acquireNoteAsset, clearNoteAssetCache } from "./obsidian-note-api";

const mermaidMocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async (_id: string, code: string) => ({
    svg: `<svg data-mermaid="ok"><text>${code.slice(0, 12)}</text></svg>`,
  })),
}));

vi.mock("mermaid", () => ({
  default: mermaidMocks,
}));

vi.mock("@neoread/api", () => ({
  api: {
    documentNote: vi.fn(async () => ({ body: "", updatedAt: "" })),
    saveDocumentNote: vi.fn(async (_id: string, body: string) => ({
      body,
      updatedAt: "",
    })),
  },
  isNoteImagePath: (path: string) =>
    /^assets\/[0-9a-f]{64}\.(png|jpg|gif|webp)$/.test(path),
  paperAttachmentSource: () => ({
    url: "/api/documents/_/attachments/_/file",
    httpHeaders: { Authorization: "Bearer test-token" },
  }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

let host: HTMLDivElement;
let root: Root;
let docCounter = 0;

const SAMPLE_OBSIDIAN_NOTE = `---
type: source
source_id: "arxiv-2603-99999-sample-paper"
title: "SamplePaper: A Study of Example Models"
aliases:
  - "SamplePaper"
venue: "Example Conference 2026"
year: 2026
url: "https://arxiv.org/abs/2603.99999"
code: ""
topics:
  - example-model
tags:
  - 论文笔记
explored: false
verified: true
---

> [!abstract] 一屏看懂
> **一句话**：在合成数据中，示例模型的得分更高，因为 $\\mathcal{L}_1$ 给出了误差上界。
> **证据**：
> | 指标 | Ours | Baseline |
> |---|---:|---:|
> | Success ↑ | 80.0 | 70.0 |
>
> ![[figures/fig_01.png|620]]
> *图 1（原文 Fig. 3）— 架构对比。*
>
> **来源**：Example Conference 2026 · [[arxiv-2601-99999-baseline|Baseline Paper]]

> [!warning]- 反方观点
> 缺少参数匹配对照。

## 三、机制

![架构图](figures/fig%2002.png)

$$
\\hat{I}_t = f_\\theta(I_{t-1}, a_t)
$$

\`\`\`mermaid
flowchart LR
  A[Video] --> B[Encoder]
\`\`\`

## 十、档案

<details onclick="alert(1)">
<summary><img src=x onerror=alert(1)>展开：§十 档案</summary>

### 细节
安全渲染，忽略危险标签：<script>window.__xss = true</script><iframe src="https://evil.example"></iframe>

</details>

![[../etc/passwd.png]]
![evil](javascript:alert(1))
`;

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === text || node.ariaLabel === text,
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-asset-url");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.clearAllMocks();
  clearNoteAssetCache();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearNoteAssetCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ObsidianNotePreview", () => {
  it("renders frontmatter, callouts with adjacent GFM tables, authenticated images, wikilinks, KaTeX, details, and strict Mermaid safely", async () => {
    await import("./chat/MathFormula");
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/note-assets?")) {
          return new Response(new Blob(["png"], { type: "image/png" }), {
            status: 200,
          });
        }
        return new Response("not found", { status: 404 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(
        <ObsidianNotePreview
          documentId="doc-obsidian"
          body={SAMPLE_OBSIDIAN_NOTE}
        />,
      );
    });

    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(host.querySelectorAll(".obsidian-embed-image img").length).toBe(2);
      expect(host.querySelector(".obsidian-mermaid-canvas svg")).not.toBeNull();
      expect(host.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(2);
    });

    // 1. Frontmatter card rendered, raw YAML stripped from body
    const fm = host.querySelector(".obsidian-frontmatter");
    expect(fm).not.toBeNull();
    expect(fm?.textContent).toContain("笔记属性");
    expect(fm?.textContent).toContain("12 项");
    expect(host.textContent).not.toContain("type: source");
    // Expand overflow properties (> 6)
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>(".obsidian-frontmatter-more")
        ?.click();
    });
    const link = fm?.querySelector<HTMLAnchorElement>(".obsidian-prop-link");
    expect(link?.href).toBe("https://arxiv.org/abs/2603.99999");
    expect(link?.rel).toBe("noopener noreferrer");
    expect(fm?.textContent).toContain("#论文笔记");
    expect(fm?.textContent).toContain("未填写");
    expect(fm?.querySelector('[data-checked="true"]')).not.toBeNull();
    expect(fm?.querySelector('[data-checked="false"]')).not.toBeNull();

    // 2. Callout with adjacent GFM table parsed into real <table>
    const abstractCallout = host.querySelector('[data-callout="abstract"]');
    expect(abstractCallout).not.toBeNull();
    expect(
      abstractCallout?.querySelector(".obsidian-callout-title")?.textContent,
    ).toBe("一屏看懂");
    const table = abstractCallout?.querySelector("table");
    expect(table).not.toBeNull();
    expect(table?.textContent).toContain("Success ↑");
    expect(table?.textContent).toContain("80.0");

    // Collapsible warning callout starts closed (`-`) and opens on click
    const warningCallout = host.querySelector('[data-callout="warning"]');
    expect(warningCallout?.getAttribute("data-open")).toBe("false");
    expect(warningCallout?.textContent).not.toContain("缺少参数匹配对照");
    await act(async () => {
      warningCallout
        ?.querySelector<HTMLButtonElement>(".obsidian-callout-toggle")
        ?.click();
    });
    expect(warningCallout?.getAttribute("data-open")).toBe("true");
    expect(warningCallout?.textContent).toContain("缺少参数匹配对照");

    // 3. Authenticated note-assets requests for wikilink and relative markdown images
    const requestedUrls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(requestedUrls).toContain(
      "/api/documents/doc-obsidian/note-assets?path=figures%2Ffig_01.png",
    );
    expect(requestedUrls).toContain(
      "/api/documents/doc-obsidian/note-assets?path=figures%2Ffig%2002.png",
    );
    expect(
      requestedUrls.some(
        (url) => url.includes("passwd") || url.includes("javascript"),
      ),
    ).toBe(false);
    // Verify Bearer header was passed
    const firstInit = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect((firstInit?.headers as Record<string, string>)?.Authorization).toBe(
      "Bearer test-token",
    );

    // Width modifier applied (`|620`)
    const firstImgBtn = host.querySelector<HTMLButtonElement>(
      ".obsidian-embed-image",
    );
    expect(firstImgBtn?.style.width).toBe("min(100%, 620px)");

    // Unsafe path rendered as inert fallback placeholder
    expect(host.textContent).toContain("图片不可用：../etc/passwd.png");

    // 4. Wikilink pill rendered with target tooltip and alias label
    const wikilink = host.querySelector<HTMLElement>(".obsidian-wikilink");
    expect(wikilink?.textContent).toBe("Baseline Paper");
    expect(wikilink?.title).toBe("arxiv-2601-99999-baseline");

    // 5. Mermaid initialized with securityLevel: 'strict'
    expect(mermaidMocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: "strict",
      }),
    );

    // 6. <details><summary> rendered safely without script/iframe/onclick execution
    const details = host.querySelector("details.obsidian-details");
    expect(details).not.toBeNull();
    expect(details?.getAttribute("onclick")).toBeNull();
    expect(details?.querySelector("summary")?.textContent).toBe(
      "展开：§十 档案",
    );
    expect(details?.querySelector("script")).toBeNull();
    expect(details?.querySelector("iframe")).toBeNull();
    expect(details?.querySelector("img")).toBeNull();
  });

  it("gracefully degrades when Mermaid fails to render", async () => {
    mermaidMocks.render.mockRejectedValueOnce(new Error("syntax error"));
    await act(async () => {
      root.render(
        <ObsidianNotePreview
          documentId="doc-mermaid-fail"
          body={"```mermaid\ninvalid diagram\n```"}
        />,
      );
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(host.textContent).toContain("Mermaid 图表渲染失败，已显示源码");
      });
    });
    expect(host.textContent).toContain("invalid diagram");
  });

  it("handles malformed KaTeX formulas without throwing uncaught errors", async () => {
    await act(async () => {
      root.render(
        <ObsidianNotePreview
          documentId="doc-bad-math"
          body={"行内 $\\nonexistentcmd{x$ 与块级\n\n$$\n\\frac{1}{\n$$"}
        />,
      );
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(host.querySelectorAll(".markdown-math").length).toBe(2);
    });
    expect(host.textContent).toContain("\\nonexistentcmd");
    expect(host.textContent).toContain("\\frac{1}{");
  });
});

it("refreshes only the selected document and disposes late image responses after release", async () => {
  let finishOldRequest!: (response: Response) => void;
  const oldRequest = new Promise<Response>((resolve) => {
    finishOldRequest = resolve;
  });
  const imageResponse = () => new Response(new Blob(["png"]));
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    imageResponse(),
  );
  fetchMock.mockReturnValueOnce(oldRequest);
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(URL.createObjectURL)
    .mockReturnValueOnce("blob:other")
    .mockReturnValueOnce("blob:new")
    .mockReturnValueOnce("blob:old");

  const old = acquireNoteAsset("doc/with space", "figure.png");
  const shared = acquireNoteAsset("doc/with space", "figure.png");
  const other = acquireNoteAsset("doc/with space-extra", "figure.png");
  expect(shared.url).toBe(old.url);
  await expect(other.url).resolves.toBe("blob:other");

  clearNoteAssetCache("doc/with space");
  const refreshed = acquireNoteAsset("doc/with space", "figure.png");
  await expect(refreshed.url).resolves.toBe("blob:new");
  const stillCached = acquireNoteAsset("doc/with space-extra", "figure.png");
  expect(stillCached.url).toBe(other.url);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(fetchMock.mock.calls[2][0]).toBe(fetchMock.mock.calls[0][0]);

  const signal = fetchMock.mock.calls[0][1]?.signal;
  old.release();
  old.release();
  expect(signal?.aborted).toBe(false);
  shared.release();
  expect(signal?.aborted).toBe(true);
  // Simulate the old fetch already resolving despite cancellation.
  finishOldRequest(imageResponse());
  await expect(old.url).resolves.toBe("blob:old");
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:old");
  const current = acquireNoteAsset("doc/with space", "figure.png");
  expect(current.url).toBe(refreshed.url);
  for (const asset of [other, stillCached, refreshed, current]) asset.release();
});

describe("PaperNote Obsidian mode & sync integration", () => {
  it("opens Obsidian notes in lossless preview mode, shows sync bar, and refreshes cleanly", async () => {
    const docId = `obs-doc-${++docCounter}`;
    const imageUrl = `/api/documents/${docId}/note-assets?path=figures%2Ffig_01.png`;
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: SAMPLE_OBSIDIAN_NOTE,
      updatedAt: "",
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/documents/${docId}/note-link`)) {
        return new Response(
          JSON.stringify({
            linked: true,
            vaultPath: "/test/obsidian/vault",
            filePath:
              "/test/obsidian/vault/wiki/sources/papers/2026/SamplePaper/arxiv-2603-99999-sample-paper.md",
            relativePath:
              "wiki/sources/papers/2026/SamplePaper/arxiv-2603-99999-sample-paper.md",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/note-assets?")) {
        return new Response(new Blob(["png"], { type: "image/png" }), {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<PaperNote documentId={docId} annotations={[]} />);
    });

    // Opens directly in preview mode with Obsidian sync bar and zero writes
    await act(async () => {
      await vi.waitFor(() => {
        expect(host.querySelector(".obsidian-sync-bar")?.textContent).toContain(
          "已同步 Obsidian · arxiv-2603-99999-sample-paper.md",
        );
        expect(host.querySelector(".obsidian-frontmatter")).not.toBeNull();
      });
    });
    expect(api.saveDocumentNote).not.toHaveBeenCalled();

    // Switching to 源码 preserves the exact raw Obsidian Markdown byte-for-byte
    await act(async () => button("源码")!.click());
    const textarea = host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="编辑论文笔记"]',
    )!;
    expect(textarea.value).toBe(SAMPLE_OBSIDIAN_NOTE);
    expect(api.saveDocumentNote).not.toHaveBeenCalled();

    // Clicking 编辑 on an Obsidian note guards against lossy Milkdown rewrite
    await act(async () => button("编辑")!.click());
    expect(host.textContent).toContain("Obsidian 扩展语法");
    expect(
      host.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="编辑论文笔记"]',
      )!.value,
    ).toBe(SAMPLE_OBSIDIAN_NOTE);
    expect(api.saveDocumentNote).not.toHaveBeenCalled();

    // Switching back to 预览 and clicking manual refresh pulls latest Obsidian changes
    await act(async () => button("预览")!.click());
    expect(host.querySelector('img[src="blob:mock-asset-url"]')).not.toBeNull();
    const initialRequests = fetchMock.mock.calls.filter(
      ([url]) => url === imageUrl,
    ).length;
    expect(initialRequests).toBe(1);
    const updatedNote =
      "---\ntitle: Updated From Obsidian\n---\n\n> [!tip] 新进展\n> 已更新\n\n![[figures/fig_01.png]]";
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: updatedNote,
      updatedAt: "",
    });
    vi.mocked(URL.createObjectURL).mockReturnValue("blob:refreshed-asset");
    await act(async () => button("刷新 Obsidian 笔记")!.click());
    await act(async () => {
      await vi.waitFor(() => {
        expect(host.textContent).toContain("Updated From Obsidian");
        expect(host.textContent).toContain("新进展");
        expect(
          host.querySelector('img[src="blob:refreshed-asset"]'),
        ).not.toBeNull();
      });
    });
    expect(
      fetchMock.mock.calls.filter(([url]) => url === imageUrl),
    ).toHaveLength(2);
  });

  it("gracefully hides the Obsidian bar when note-link returns 404 and auto-refreshes on focus only when not dirty", async () => {
    const docId = `obs-focus-${++docCounter}`;
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: "---\ntitle: Initial\n---\n\nInitial body",
      updatedAt: "",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not Found", { status: 404 })),
    );

    await act(async () => {
      root.render(<PaperNote documentId={docId} annotations={[]} />);
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(host.textContent).toContain("Initial body");
      });
    });
    expect(host.querySelector(".obsidian-sync-bar")).toBeNull();

    // Window focus while clean silently fetches latest content
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: "---\ntitle: Synced\n---\n\nSynced from Obsidian",
      updatedAt: "",
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(host.textContent).toContain("Synced from Obsidian");
      });
    });

    // When local edits are dirty, window focus must NOT overwrite them
    await act(async () => button("源码")!.click());
    const textarea = host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="编辑论文笔记"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(textarea, "---\ntitle: Local Draft\n---\n\nUnsaved typing");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.mocked(api.documentNote).mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(api.documentNote).not.toHaveBeenCalled();
    expect(textarea.value).toContain("Unsaved typing");
  });
});
