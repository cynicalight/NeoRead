import { t } from "./i18n";
import { useSyncExternalStore, type ReactNode } from "react";
import { Expand, MessageSquarePlus, Quote, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import type { PDFBlockAction, SelectionAnchor } from "@neoread/core";
import { CopyButton, CopyLatexButton } from "./CopyButton";
import {
  formulaExpressions,
  splitFormulaTag,
  useFormulaSource,
} from "./translation/formulaNumbers";
/**
 * After the pointer leaves a block, its toolbar stays clickable this long, so
 * the pointer can cross a gap to reach it. Reaching the toolbar or the block
 * again keeps it; another block takes over at once, unless the pointer is
 * still heading for the toolbar (`ToolbarAim`).
 */
export const blockActionsHold = 320;
let actionAnchor: SelectionAnchor | undefined;
/**
 * The button of the block action being handled. Actions pass through several
 * reader layers without event objects; the note editor opens beside it.
 */
export function takeBlockActionAnchor() {
  const anchor = actionAnchor;
  actionAnchor = undefined;
  return anchor;
}
/**
 * Whether an image block carries a note, as the active reader's annotations
 * say; its toolbar then offers to delete that note.
 */
let notedFigure: (block: object) => boolean = () => false;
const notedListeners = new Set<() => void>();
export function setNotedFigure(lookup: (block: object) => boolean) {
  notedFigure = lookup;
  notedListeners.forEach((listener) => listener());
  return () => {
    if (notedFigure !== lookup) return;
    notedFigure = () => false;
    notedListeners.forEach((listener) => listener());
  };
}
const subscribeNoted = (listener: () => void) => {
  notedListeners.add(listener);
  return () => {
    notedListeners.delete(listener);
  };
};
function FormulaCopy({ id }: { id: string }) {
  const source = useFormulaSource((state) => state.lookup?.(id));
  if (!source) return null;
  const tex = formulaExpressions(splitFormulaTag(source).markdown)
    .map((expression) => expression.trim())
    .join("\n");
  return tex && <CopyLatexButton tex={tex} />;
}
/** A block-specific icon action shown before the shared ones. */
export type BlockTool = {
  action: string;
  label: string;
  icon: ReactNode;
  run: () => void;
};
// Shared by PDF layout blocks and EPUB paragraphs.
export function BlockActions<
  Block extends { id?: string; image?: string; label?: string },
>({
  block,
  onAction,
  tools = [],
  shared = true,
}: {
  block: Block;
  onAction: (block: Block, action: PDFBlockAction) => void;
  tools?: BlockTool[];
  /** Preview, copy and ask-AI; off where only the block's tools apply. */
  shared?: boolean;
}) {
  const noted = useSyncExternalStore(subscribeNoted, () =>
    block.image ? notedFigure(block) : false,
  );
  const action = (name: PDFBlockAction, label: string, icon: ReactNode) => (
    <Button
      data-block-action={name}
      size="icon-xs"
      variant="secondary"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        actionAnchor = {
          x: rect.left + rect.width / 2,
          top: rect.top,
          bottom: rect.bottom,
        };
        onAction(block, name);
        actionAnchor = undefined;
      }}
    >
      {icon}
    </Button>
  );
  return (
    <div className="block-actions">
      {tools.map((tool) => (
        <Button
          key={tool.label}
          data-block-action={tool.action}
          size="icon-xs"
          variant="secondary"
          aria-label={tool.label}
          title={tool.label}
          onClick={(event) => {
            event.stopPropagation();
            tool.run();
          }}
        >
          {tool.icon}
        </Button>
      ))}
      {shared &&
        block.image &&
        action("note", t("批注此图"), <MessageSquarePlus />)}
      {shared && noted && action("removeNote", t("删除批注"), <Trash2 />)}
      {shared &&
        block.image &&
        action("preview", t("放大查看原图"), <Expand />)}
      {shared && (
        <CopyButton
          data-block-action="copy"
          variant="secondary"
          label={block.image ? t("复制图片") : t("复制此段")}
          onCopy={(event) => {
            event.stopPropagation();
            // The host copies asynchronously and reports failures itself.
            onAction(block, "copy");
            return true;
          }}
        />
      )}
      {shared &&
        block.id &&
        (block.label === "display_formula" ||
          block.label === "inline_formula") && <FormulaCopy id={block.id} />}
      {shared &&
        block.image &&
        action("attach", t("引用此图"), <Quote />)}
      {shared &&
        action(
          "explain",
          block.image ? t("AI 解释此图") : t("询问 AI 此段"),
          <Sparkles />,
        )}
    </div>
  );
}
