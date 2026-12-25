import { t } from "./i18n";
import type { RefObject } from "react";
import type { Annotation, SelectionAnchor } from "@neoread/core";
import { Trash2, StickyNote, SquarePen, Sparkles, Quote } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@neoread/ui/components/tooltip";
import { SelectionToolbar } from "./SelectionToolbar";
import { ColorSwatches } from "./ColorSwatches";
import { selectionToolLabel } from "./selection-tools";

export const annotationLabels = () => ({
  ink: t("画笔"),
  highlight: t("高亮"),
  underline: t("下划线"),
  note: t("批注", { context: "kind" }),
  question: t("问题", { context: "kind" }),
  bookmark: t("书签", { context: "kind" }),
});

const deleteLabels = () => ({
  ink: t("删除笔迹"),
  highlight: t("删除高亮"),
  underline: t("删除下划线"),
  note: t("删除批注"),
  question: t("删除问题"),
  bookmark: t("删除书签"),
});

export function AnnotationToolbar({
  annotation,
  anchor,
  pane,
  deleting = false,
  onDelete,
  onNote,
  onAskAI,
  onQuote,
  onAnswer,
  onColor,
}: {
  annotation: Annotation;
  anchor: SelectionAnchor;
  pane: RefObject<HTMLDivElement | null>;
  deleting?: boolean;
  onDelete: (id: string) => void;
  onNote: (annotation: Annotation) => void;
  onAskAI: (annotation: Annotation) => void;
  onQuote: (annotation: Annotation) => void;
  onAnswer?: (annotation: Annotation) => void;
  onColor?: (annotation: Annotation, color: string) => void;
}) {
  const hasNote = !!annotation.note.trim();
  const question = annotation.kind === "question";
  const actions = [
    {
      label: question ? t("编辑问题") : hasNote ? t("编辑批注") : t("添加批注"),
      Icon: hasNote ? SquarePen : StickyNote,
      onClick: () => onNote(annotation),
    },
    question && onAnswer && !annotation.answerId
      ? {
          label: t("让 AI 回答"),
          Icon: Sparkles,
          onClick: () => onAnswer(annotation),
        }
      : {
          label: selectionToolLabel("askAI"),
          Icon: Sparkles,
          onClick: () => onAskAI(annotation),
        },
    {
      label: selectionToolLabel("quote"),
      Icon: Quote,
      onClick: () => onQuote(annotation),
    },
    {
      label: deleteLabels()[annotation.kind],
      Icon: Trash2,
      onClick: () => onDelete(annotation.id),
    },
  ];
  return (
    <SelectionToolbar anchor={anchor} pane={pane} label={t("批注操作")}>
      {onColor && annotation.kind !== "bookmark" && (
        <ColorSwatches
          action={t("标记")}
          current={annotation.color}
          disabled={deleting}
          onPick={(color) => onColor(annotation, color)}
        />
      )}
      {actions.map(({ label, Icon, onClick }) => (
        <Tooltip key={label}>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={label}
                disabled={deleting}
                onClick={onClick}
              />
            }
          >
            <Icon />
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ))}
    </SelectionToolbar>
  );
}
