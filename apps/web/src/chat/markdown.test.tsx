import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { MessageMarkdown, safeMarkdownURL } from "./MessageMarkdown";
import { markdownFixture } from "./fixtures";
import { nearBottom } from "./useChatScroll";
function render(content: string, generating = false) {
  return renderToStaticMarkup(
    <MessageMarkdown
      content={content}
      generating={generating}
      animated={false}
    />,
  );
}
describe("Markdown received source vs display", () => {
  it("renders external links as navigable anchors", () => {
    const dom = new JSDOM(render("[项目](https://example.com)"));
    const link = dom.window.document.querySelector<HTMLAnchorElement>("a");
    expect(link?.href).toBe("https://example.com/");
    expect(link?.target).toBe("_blank");
    dom.window.close();
  });
  it("does not load remote or local images from assistant text", () => {
    const dom = new JSDOM(render("![remote](https://example.org/private.png) ![workspace](plot.png) ![disk](file:///tmp/plot.png)"));
    expect(dom.window.document.querySelector("img")).toBeNull();
    expect(dom.window.document.body.textContent).toContain("workspace");
    dom.window.close();
  });
  it("keeps the heading visible while streaming incomplete Markdown", () => {
    for (const cut of [3, 49, 99, 512, 800]) {
      const page = new JSDOM(render(markdownFixture.slice(0, cut), true));
      expect(page.window.document.body.textContent).toContain(
        cut === 3 ? "流" : "流式阅读 Streaming",
      );
      page.window.close();
    }
  });
  it("resolves cross-block definitions, omits active HTML and never fetches model images", () => {
    const dom = new JSDOM(render(markdownFixture));
    expect(dom.window.document.querySelector("script,img,iframe")).toBeNull();
    expect(
      dom.window.document.querySelector(
        '[aria-label="复制链接 https://example.com"]',
      ),
    ).not.toBeNull();
    expect(
      dom.window.document.querySelector("[data-footnotes]"),
    ).not.toBeNull();
    dom.window.close();
  });
  it.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "//evil.com",
    "/api/private",
  ])("rejects unsafe URL %s", (url) => expect(safeMarkdownURL(url)).toBe(""));
  it("uses the sidebar bottom threshold", () => {
    expect(nearBottom(70, 200, 100)).toBe(false);
    expect(nearBottom(80, 200, 100)).toBe(true);
  });
});

describe("Chinese emphasis", () => {
  it.each([false, true])(
    "renders Chinese emphasis with punctuation (generating=%s)",
    (generating) => {
      const dom = new JSDOM(
        render("这是**“核心概念”**的解释，**中文加粗**。`**原样**`", generating),
      );
      expect(
        [...dom.window.document.querySelectorAll("strong")].map(
          (n) => n.textContent,
        ),
      ).toEqual(["“核心概念”", "中文加粗"]);
      expect(dom.window.document.querySelector("code")?.textContent).toBe(
        "**原样**",
      );
      dom.window.close();
    },
  );
});
