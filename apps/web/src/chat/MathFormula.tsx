import { useMemo } from "react";
import "katex/dist/katex.min.css";
import { renderTeX } from "./tex-render";
import { CopyLatexButton } from "../CopyButton";
import { t } from "../i18n";
import { copyText } from "./clipboard";
export default function MathFormula({
  value,
  display,
}: {
  value: string;
  display: boolean;
}) {
  const rendered = useMemo(() => renderTeX(value, display), [value, display]);
  // HTML is produced exclusively by KaTeX with trust disabled, never by model HTML.
  const math = <span dangerouslySetInnerHTML={{ __html: rendered.html }} />;
  if (!rendered.display) {
    return (
      <span
        className="markdown-math"
        data-tex={value}
        role="button"
        tabIndex={0}
        aria-label={`${t("复制 LaTeX")} ${value}`}
        onClick={(event) => {
          if (event.detail > 1 || window.getSelection()?.isCollapsed === false)
            return;
          event.stopPropagation();
          void copyText(value, t("已复制LaTeX公式。"));
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) event.currentTarget.click();
        }}
      >
        {math}
      </span>
    );
  }
  return (
    <span className="markdown-math display" data-tex={value}>
      {math}
      <span className="block-actions">
        <CopyLatexButton tex={value} />
      </span>
    </span>
  );
}
