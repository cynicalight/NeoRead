import { FormulaRow } from "./FormulaRow";
import { formulaExpressions } from "./formulaNumbers";
import katex from "katex";
import { MessageMarkdown } from "../chat/MessageMarkdown";
import type { ReactNode } from "react";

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
