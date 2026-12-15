import "katex/dist/katex.min.css";
import { renderTeX } from "../chat/tex-render";

/**
 * KaTeX output only, with the same safety limits and display-only fallbacks
 * (`\tag`, `align`) as message previews.
 */
export function renderNoteMath(dom: HTMLElement, tex: string, display: boolean) {
  dom.innerHTML = renderTeX(tex, display).html;
}
