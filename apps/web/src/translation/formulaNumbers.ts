import type { PDFBlock } from "@neoread/core";
import { create } from "zustand";

// PDF.js and the reading panes mount their toolbars in separate React roots.
export const useFormulaSource = create<{
  lookup?: (id: string) => string | undefined;
}>(() => ({}));

export function formulaExpressions(markdown: string) {
  return Array.from(
    markdown.matchAll(/\$\$([\s\S]*?)\$\$/g),
    (match) => match[1] ?? "",
  );
}

/** Pair neighboring equation numbers without changing the extracted source blocks. */
export function formulaNumbers(blocks: PDFBlock[]) {
  const byFormula = new Map<string, string>();
  const pairedIds = new Set<string>();
  const formulas = blocks.filter((b) => b.label === "display_formula");
  function pair(number: PDFBlock, side: "right" | "left") {
    const n = number.bounds;
    const candidates = formulas
      .flatMap((formula) => {
        if (formula.page !== number.page || byFormula.has(formula.id))
          return [];
        const f = formula.bounds;
        const overlap =
          Math.min(f.y + f.height, n.y + n.height) - Math.max(f.y, n.y);
        const gap =
          side === "right" ? n.x - (f.x + f.width) : f.x - (n.x + n.width);
        if (
          Math.min(f.height, n.height) <= 0 ||
          overlap / Math.min(f.height, n.height) < 0.4 ||
          gap < -0.01 ||
          gap > 0.25
        )
          return [];
        return [
          {
            formula,
            distance:
              Math.max(0, gap) +
              Math.abs(f.y + f.height / 2 - n.y - n.height / 2),
          },
        ];
      })
      .sort((a, b) => a.distance - b.distance);
    if (
      !candidates.length ||
      (candidates[1] && candidates[1].distance - candidates[0].distance < 0.01)
    )
      return;
    byFormula.set(candidates[0].formula.id, number.text.trim());
    pairedIds.add(number.id);
  }
  // Reserve right-hand numbers before a closer number across the gutter can claim a formula.
  for (const side of ["right", "left"] as const) {
    for (const number of blocks) {
      if (
        number.label !== "formula_number" ||
        pairedIds.has(number.id) ||
        !number.text.trim()
      )
        continue;
      pair(number, side);
    }
  }
  return { byFormula, pairedIds };
}

/**
 * The server stores a validated equation number as the trailing `\tag*{…}` of
 * converted formula Markdown, so exports render it. The reader shows it in the
 * formula row instead.
 */
export function splitFormulaTag(markdown: string) {
  const match = /\n?\\tag\*\{((?:\\[{}]|[^{}])*)\}\s*\n?\$\$\s*$/.exec(
    markdown,
  );
  if (!match) return { markdown };
  return {
    markdown: `${markdown.slice(0, match.index)}\n$$\n`,
    number: match[1].replace(/\\([{}])/g, "$1"),
  };
}
