import { FormulaRow } from "./FormulaRow";
import { formulaExpressions } from "./formulaNumbers";
import katex from "katex";
import { MessageMarkdown } from "../chat/MessageMarkdown";
import { useCallback, useState, type ReactNode } from "react";

// Markdown errors can render as plain text. Only replace the crop when the
// renderer actually produced a table and all its math can be typeset.
export function TableFragment({
  content,
  fallback,
}: {
  content: string;
  fallback: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const checkTable = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      if (!element.querySelector("table")) {
        setFailed(true);
        return;
      }
      try {
        for (const expression of content.matchAll(/(?<!\\)\$[^$\n]+\$/g)) {
          const tex = expression[0].slice(1, -1).replaceAll("\\|", "|");
          katex.renderToString(tex, {
            throwOnError: true,
            trust: false,
            strict: "ignore",
            maxExpand: 100,
            maxSize: 20,
          });
        }
      } catch {
        setFailed(true);
      }
    },
    [content],
  );
  return failed ? (
    fallback
  ) : (
    <div ref={checkTable} className="translation-table">
      <MessageMarkdown content={content} resizableTables />
    </div>
  );
}

export default function FormulaFragment({
  content,
  fallback,
  number,
}: {
  content: string;
  fallback: ReactNode;
  number?: string;
}) {
  const expressions = formulaExpressions(content);
  try {
    if (!expressions.length)
      return <FormulaRow number={number}>{fallback}</FormulaRow>;
    for (const expression of expressions) {
      katex.renderToString(expression, {
        throwOnError: true,
        trust: false,
        strict: "ignore",
        maxExpand: 100,
        maxSize: 20,
      });
    }
  } catch {
    return <FormulaRow number={number}>{fallback}</FormulaRow>;
  }
  // remark-math treats text on the opening fence as metadata, not TeX.
  const markdown = content.replace(
    /\$\$([\s\S]*?)\$\$/g,
    (_, tex: string) => `\n$$\n${tex.trim()}\n$$\n`,
  );
  return (
    <FormulaRow number={number}>
      <MessageMarkdown content={markdown} />
    </FormulaRow>
  );
}
