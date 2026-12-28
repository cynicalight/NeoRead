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
  return (
    <FormulaRow number={number}>
      <MessageMarkdown content={content} />
    </FormulaRow>
  );
}
