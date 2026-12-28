import { useMemo } from "react";
import "katex/dist/katex.min.css";
import { renderTeX } from "./tex-render";
import { CopyLatexButton } from "../CopyButton";
export default function MathFormula({
  value,
  display,
}: {
  value: string;
  display: boolean;
}) {
  const rendered = useMemo(() => renderTeX(value, display), [value, display]);
  // HTML is produced exclusively by KaTeX with trust disabled, never by model HTML.
  return (
    <span
      className={rendered.display ? "markdown-math display" : "markdown-math"}
      data-tex={value}
    >
      <span dangerouslySetInnerHTML={{ __html: rendered.html }} />
      <span className="block-actions">
        <CopyLatexButton tex={value} />
      </span>
    </span>
  );
}
