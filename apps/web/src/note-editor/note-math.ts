import katex from "katex";
import "katex/dist/katex.min.css";

/** KaTeX output only, with the same safety limits as message previews. */
export function renderNoteMath(dom: HTMLElement, tex: string, display: boolean) {
  dom.innerHTML = katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    trust: false,
    strict: "warn",
    maxExpand: 100,
    maxSize: 20,
  });
}
