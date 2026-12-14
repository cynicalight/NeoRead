import { t } from "./i18n";
import {
  ArrowRightLeft,
  BookOpen,
  ChartColumn,
  FileDown,
  FolderOpen,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { Document, LibraryMode } from "@neoread/core";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@neoread/ui/components/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@neoread/ui/components/dropdown-menu";
import { reparseDocument } from "./reparse-document";
import { revealFile } from "./papers/actions";
import { CategorySubmenu, ReadingStatusSubmenu } from "./papers/PaperMenu";
import { useBookUI } from "./papers/state";

const kits = {
  context: { Item: ContextMenuItem, Separator: ContextMenuSeparator },
  dropdown: { Item: DropdownMenuItem, Separator: DropdownMenuSeparator },
};

export interface BookMenuActions {
  overview: (doc: Document) => void;
  usage: (doc: Document) => void;
  move?: (doc: Document, library: LibraryMode) => void;
  export: (doc: Document) => void;
  trash: (doc: Document) => void;
}

/** Menu items for one document in the book library. */
export function BookMenuItems({
  kind,
  doc,
  actions,
}: {
  kind: keyof typeof kits;
  doc: Document;
  actions: BookMenuActions;
}) {
  const K = kits[kind];
  return (
    <>
      <CategorySubmenu
        kind={kind}
        docs={[doc]}
        onNew={() => useBookUI.getState().setNaming([doc.id])}
      />
      <ReadingStatusSubmenu kind={kind} docs={[doc]} />
      <K.Separator />
      <K.Item onClick={() => actions.overview(doc)}>
        <BookOpen />
        {t("文档概要")}
      </K.Item>
      {kind === "context" && (
        <K.Item onClick={() => actions.usage(doc)}>
          <ChartColumn />
          {t("用量统计")}
        </K.Item>
      )}
      <K.Item onClick={() => void reparseDocument(doc)}>
        <RefreshCw />
        {t("重新识别")}
      </K.Item>
      {window.neoreadDesktop?.showDocumentFile && (
        <K.Item onClick={() => revealFile(doc)}>
          <FolderOpen />
          {window.neoreadDesktop.platform === "darwin"
            ? t("在 Finder 中显示")
            : t("在文件夹中显示")}
        </K.Item>
      )}
      <K.Item onClick={() => actions.export(doc)}>
        <FileDown />
        {t("导出…")}
      </K.Item>
      {actions.move && (doc.type === "pdf" || doc.library === "papers") && (
        <K.Item
          onClick={() =>
            actions.move!(doc, doc.library === "papers" ? "books" : "papers")
          }
        >
          <ArrowRightLeft />
          {doc.library === "papers" ? t("移到图书库") : t("移到论文库")}
        </K.Item>
      )}
      <K.Separator />
      <K.Item variant="destructive" onClick={() => actions.trash(doc)}>
        <Trash2 />
        {t("移到回收站")}
      </K.Item>
    </>
  );
}
