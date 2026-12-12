import type { PDFBlock, ReaderTheme, TranslationBlock } from "@neoread/core";
import { Languages, RotateCcw, Sigma, Table2 } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "../i18n";

/** Blocks shown as their original instead of a translation. */
export const preservedLabels = [
  "reference",
  "reference_content",
  "display_formula",
  "inline_formula",
  "formula_number",
  "header",
  "footer",
  "number",
];

/**
 * A paragraph action beside preview, copy and ask-AI: `convert` redoes the
 * block's formula or table image, `translate` requests its text again.
 */
export type ParagraphTool = {
  action: "convert" | "translate";
  label: string;
  icon: ReactNode;
};

/** Whether translation panes show a formula's or table's image, not its conversion. */
export function originalAssets(
  theme: Pick<ReaderTheme, "formulaOriginal" | "tableOriginal">,
) {
  return {
    formulaOriginal: theme.formulaOriginal === true,
    tableOriginal: theme.tableOriginal !== false,
  };
}

type ToolBlock = Pick<PDFBlock, "label" | "image" | "caption">;

/** The actions a paragraph offers for its current translation state. */
export function paragraphTools(
  block: ToolBlock,
  translation: TranslationBlock | undefined,
  {
    paused = false,
    showTranslation = true,
    formulaOriginal = false,
    tableOriginal = false,
  } = {},
): ParagraphTool[] {
  if (!showTranslation) return [];
  const tools: ParagraphTool[] = [];
  const status = translation?.status;
  const halted = paused && status === "pending";
  if (["display_formula", "inline_formula"].includes(block.label)) {
    if (
      block.image &&
      !formulaOriginal &&
      (status === "failed" || status === "idle" || halted)
    )
      tools.push({
        action: "convert",
        label: status === "failed" ? t("重试公式") : t("识别公式"),
        icon: <Sigma />,
      });
    return tools;
  }
  // A captioned table's record status belongs to its caption; the
  // conversion keeps its own.
  const conversion =
    block.label === "table" && block.image ? translation?.table : undefined;
  if (conversion && !conversion.markdown && !tableOriginal) {
    const converting = block.caption?.trim() ? conversion.status : status;
    if (converting === "failed")
      tools.push({ action: "convert", label: t("重试表格"), icon: <Table2 /> });
    else if (
      (converting !== "pending" && converting !== "running") ||
      (paused && converting === "pending")
    )
      tools.push({ action: "convert", label: t("识别表格"), icon: <Table2 /> });
  }
  const asset =
    !!block.image ||
    ["algorithm", "table", "chart", "image"].includes(block.label);
  if (preservedLabels.includes(block.label) || (asset && !block.caption))
    return tools;
  if (status === "complete" || status === "failed")
    tools.push({
      action: "translate",
      label: t("重新翻译此段"),
      icon: <RotateCcw />,
    });
  else if (status === "idle" || halted)
    tools.push({
      action: "translate",
      label: t("翻译此段"),
      icon: <Languages />,
    });
  return tools;
}
