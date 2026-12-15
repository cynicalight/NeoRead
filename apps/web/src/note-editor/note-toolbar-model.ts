import {
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  TextQuote,
  Sigma,
  Table2,
  type LucideProps,
} from "lucide-react";
import type { ComponentType } from "react";
import { t } from "../i18n";
import { isMac } from "../shortcuts/shortcuts";
import type { NoteAction } from "./note-actions";

type Icon = ComponentType<LucideProps>;

export interface NoteToolbarContext {
  canUpload: boolean;
  /** Annotations can be cited (the note belongs to a document). */
  canCite?: boolean;
}

/** `["Mod", "Shift", "K"]` as ⌘⇧K on macOS and Ctrl+Shift+K elsewhere. */
export function shortcutLabel(keys: string[], mac = isMac()) {
  if (mac)
    return keys
      .map((key) =>
        key === "Mod" ? "⌘" : key === "Shift" ? "⇧" : key === "Alt" ? "⌥" : key,
      )
      .join("");
  return keys
    .map((key) => (key === "Mod" ? "Ctrl" : key))
    .join("+");
}

export interface SlashCommand {
  id: string;
  label: string;
  icon: Icon;
  keywords: string[];
  action?: NoteAction;
}

/** Slash commands matching `query`, in menu order. */
export function slashCommands(
  query: string,
  context: NoteToolbarContext,
): SlashCommand[] {
  const all: (SlashCommand | false)[] = [
    !!context.canCite && {
      id: "cite",
      label: t("引用原文"),
      icon: TextQuote,
      keywords: ["yinyong", "yy", "cite", "quote"],
    },
    {
      id: "math",
      label: t("公式"),
      icon: Sigma,
      keywords: ["gongshi", "gs", "math", "formula"],
      action: { type: "math" },
    },
    {
      id: "table",
      label: t("表格"),
      icon: Table2,
      keywords: ["biaoge", "bg", "table"],
      action: { type: "table" },
    },
    context.canUpload && {
      id: "image",
      label: t("图片"),
      icon: ImagePlus,
      keywords: ["tupian", "tp", "image", "picture"],
    },
    {
      id: "rule",
      label: t("分割线"),
      icon: Minus,
      keywords: ["fengexian", "fgx", "hr", "divider", "line"],
      action: { type: "rule" },
    },
    ...(["h1", "h2", "h3"] as const).map((format, index): SlashCommand => ({
      id: format,
      label: t("标题 {{level}}", { level: index + 1 }),
      icon: [Heading1, Heading2, Heading3][index] ?? Heading1,
      keywords: ["biaoti", "bt", "heading", format],
      action: { type: "block", format },
    })),
    {
      id: "bullet",
      label: t("无序列表"),
      icon: List,
      keywords: ["liebiao", "lb", "list", "bullet", "wuxu"],
      action: { type: "block", format: "bullet" } satisfies NoteAction,
    },
    {
      id: "ordered",
      label: t("有序列表"),
      icon: ListOrdered,
      keywords: ["liebiao", "lb", "list", "ordered", "youxu"],
      action: { type: "block", format: "ordered" } satisfies NoteAction,
    },
    {
      id: "task",
      label: t("任务列表"),
      icon: ListTodo,
      keywords: ["renwu", "rw", "todo", "task"],
      action: { type: "block", format: "task" } satisfies NoteAction,
    },
  ];
  const q = query.trim().toLowerCase();
  return all.filter(
    (command): command is SlashCommand =>
      !!command &&
      (!q ||
        command.label.toLowerCase().includes(q) ||
        command.keywords.some((keyword) => keyword.startsWith(q))),
  );
}
