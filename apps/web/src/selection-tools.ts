import {
  selectionTools,
  type ReaderTheme,
  type SelectionTool,
} from "@neoread/core";
import { t } from "./i18n";

export function selectionToolLabel(tool: SelectionTool) {
  switch (tool) {
    case "highlight":
      return t("高亮");
    case "underline":
      return t("下划线");
    case "note":
      return t("添加批注");
    case "question":
      return t("提问");
    case "askAI":
      return t("问 AI");
    case "quote":
      return t("加入对话");
    case "citeNote":
      return t("引用到笔记");
    case "translate":
      return t("划词翻译");
    case "readAloud":
      return t("朗读选中内容");
  }
}

/** Unknown stored names are ignored, so every current tool shows unless hidden. */
export function shownSelectionTools(
  theme: Pick<ReaderTheme, "hiddenSelectionTools">,
): Set<SelectionTool> {
  const hidden = Array.isArray(theme.hiddenSelectionTools)
    ? theme.hiddenSelectionTools
    : [];
  return new Set(selectionTools.filter((tool) => !hidden.includes(tool)));
}

export function withSelectionTool(
  theme: Pick<ReaderTheme, "hiddenSelectionTools">,
  tool: SelectionTool,
  shown: boolean,
): SelectionTool[] {
  const visible = shownSelectionTools(theme);
  if (shown) visible.add(tool);
  else visible.delete(tool);
  return selectionTools.filter((name) => !visible.has(name));
}
