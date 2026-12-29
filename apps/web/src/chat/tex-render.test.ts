import katex from "katex";
import { describe, expect, it, vi } from "vitest";
import { renderTeX, stripTeXTags } from "./tex-render";

const error = (html: string) => html.includes("katex-error");

describe("renderTeX", () => {
  it("recovers a trailing escaped prime only with an inline base", () => {
    expect(renderTeX(String.raw`3\'`, false)).toEqual(renderTeX("3'", false));
    expect(error(renderTeX(String.raw`\'`, false).html)).toBe(true);
    expect(error(renderTeX(String.raw`3\'`, true).html)).toBe(true);
    expect(renderTeX(String.raw`\'e`, false).html).not.toContain("katex-error");
  });
  it("renders tagged display equations in display mode", () => {
    const result = renderTeX(String.raw`E=mc^2 \tag{1}`, true);
    expect(result.display).toBe(true);
    expect(error(result.html)).toBe(false);
    expect(result.html).toContain("katex-display");
    expect(result.html).toContain("(1)");
  });

  it.each([
    String.raw`E=mc^2 \tag{1}`,
    String.raw`a \tag*{A}`,
    String.raw`\begin{align}a&=b\\c&=d\end{align}`,
    String.raw`\begin{equation}x\end{equation}`,
  ])(
    "shows display-only syntax between inline delimiters as display: %s",
    (value) => {
      const result = renderTeX(value, false);
      expect(result.display).toBe(true);
      expect(error(result.html)).toBe(false);
    },
  );

  it("drops a tag KaTeX still rejects instead of failing the formula", () => {
    const result = renderTeX(String.raw`a \tag{1} \tag{2}`, true);
    expect(result.display).toBe(true);
    expect(error(result.html)).toBe(false);
    expect(result.html).not.toContain("(1)");
  });

  it("keeps ordinary inline and display formulas unchanged", () => {
    const inline = renderTeX(String.raw`\frac{a}{b}`, false);
    expect(inline.display).toBe(false);
    expect(inline.html).not.toContain("katex-display");
    expect(error(inline.html)).toBe(false);
    const display = renderTeX(String.raw`\sum_i x_i`, true);
    expect(display.display).toBe(true);
    expect(display.html).toContain("katex-display");
  });

  it("keeps KaTeX's inline error for other invalid TeX", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = renderTeX(String.raw`\frac{a`, false);
    expect(result.display).toBe(false);
    expect(error(result.html)).toBe(true);
  });

  it("retries only after removing a tag that leaves a formula body", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const render = vi.spyOn(katex, "renderToString");
    // Surrounding whitespace is not a tag: one failed try, then the error.
    const spaced = renderTeX(String.raw` \frac{a `, true);
    expect(render).toHaveBeenCalledTimes(2);
    expect(error(spaced.html)).toBe(true);
    // Two conflicting tags and nothing else keep KaTeX's readable error.
    const tags = renderTeX(String.raw`\tag{1}\tag{2}`, true);
    expect(error(tags.html)).toBe(true);
    expect(tags.html).toContain("tag");
    render.mockRestore();
  });

  it("passes caller options such as MathML output", () => {
    const result = renderTeX(String.raw`x \tag{2}`, false, {
      output: "mathml",
    });
    expect(result.display).toBe(true);
    expect(result.html).toContain('display="block"');
  });
});

describe("stripTeXTags", () => {
  it("removes tags with nested braces and leaves malformed ones", () => {
    expect(stripTeXTags(String.raw`a \tag{\text{(b)}} + c \tag*{d}`)).toBe(
      String.raw`a  + c`,
    );
    expect(stripTeXTags(String.raw`a \tag{1`)).toBe(String.raw`a \tag{1`);
    expect(stripTeXTags(String.raw`a \tag{\}} b`)).toBe("a  b");
    expect(stripTeXTags(" a ")).toBe(" a ");
  });
});
