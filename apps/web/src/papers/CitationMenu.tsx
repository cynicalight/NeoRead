import { Copy, Download, Link } from "lucide-react";
import type { Document } from "@neoread/core";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@neoread/ui/components/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { toast } from "sonner";
import { copyText } from "../chat/clipboard";
import {
  citationStyles,
  formatCitations,
  titleAndLink,
  type CitationStyle,
} from "./citation";
import { usePaperUI } from "./state";
import { t } from "../i18n";

const quick: CitationStyle[] = ["gb7714", "apa", "bibtex"];

export async function copyCitations(docs: Document[], style: CitationStyle) {
  try {
    const text = await formatCitations(docs, style);
    await copyText(
      text,
      t("已复制 {{style}} 引用", { style: citationStyles[style].label }),
    );
  } catch (e) {
    toast.error(
      t("无法生成引用：{{message}}", { message: (e as Error).message }),
    );
  }
}

export const exportCitations = (docs: Document[], title: string) =>
  usePaperUI.getState().setExporting({ ids: docs.map((d) => d.id), title });

/** Copy items for a paper menu; `kind` picks dropdown or context menu parts. */
export function CitationMenuItems({
  kind,
  docs,
  nested = false,
}: {
  kind: "dropdown" | "context";
  docs: Document[];
  nested?: boolean;
}) {
  const Item = kind === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Separator =
    kind === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  const items = (
    <>
      {quick.map((style) => (
        <Item key={style} onClick={() => void copyCitations(docs, style)}>
          <Copy />
          {t("复制 {{style}}", { style: citationStyles[style].label })}
        </Item>
      ))}
      {docs.length === 1 && (
        <Item
          onClick={() =>
            void copyText(titleAndLink(docs[0]), t("已复制标题和链接"))
          }
        >
          <Link />
          {t("复制标题和链接")}
        </Item>
      )}
      <Separator />
      <Item
        onClick={() =>
          exportCitations(
            docs,
            docs.length === 1
              ? docs[0].title
              : t("{{count}} 篇论文", { count: docs.length }),
          )
        }
      >
        <Download />
        {t("导出引用…")}
      </Item>
    </>
  );
  if (!nested) return items;
  if (kind === "dropdown")
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>{t("引用")}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-48">
          {items}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>{t("引用")}</ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-48">{items}</ContextMenuSubContent>
    </ContextMenuSub>
  );
}
