import type { ReactNode } from "react";
import { t } from "./i18n";
import {
  BookOpen,
  FileDown,
  FolderMinus,
  FolderPlus,
  Quote,
  RefreshCw,
  Star,
  Tag,
  Trash2,
} from "lucide-react";
import type { Document } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import {
  addToCategory,
  removeFromCategory,
  setStarred,
  toggleTagFor,
} from "./papers/actions";
import { categoryTree, flattenCategories, hasTag } from "./papers/model";
import { reparseDocuments } from "./reparse-document";

/** The batch actions shared by the paper and book libraries. */
export function DocumentBatchBar({
  docs,
  allChecked,
  onToggleAll,
  countLabel,
  categories,
  tags,
  category,
  onOpen,
  onExport,
  onExportCitations,
  onNewCategory,
  onNewTag,
  onTrash,
  className,
  leading,
}: {
  /** The selected documents. */
  docs: Document[];
  allChecked: boolean;
  onToggleAll: () => void;
  countLabel: string;
  categories: string[];
  tags: string[];
  /** The category being viewed; offers removing the selection from it. */
  category?: string;
  onOpen?: (docs: Document[]) => void;
  onExport: (docs: Document[]) => void;
  onExportCitations?: (docs: Document[]) => void;
  onNewCategory: (docs: Document[]) => void;
  onNewTag: (docs: Document[]) => void;
  onTrash: (docs: Document[]) => void;
  className: string;
  leading?: ReactNode;
}) {
  const none = !docs.length;
  return (
    <div className={className} role="toolbar" aria-label={t("批量操作")}>
      {leading}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={allChecked}
          indeterminate={docs.length > 0 && !allChecked}
          onCheckedChange={onToggleAll}
        />
        {t("全选")}
      </label>
      <span className="text-sm text-muted-foreground" role="status">
        {countLabel}
      </span>
      <div className="ml-auto flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={none}
          onClick={() => void reparseDocuments(docs)}
        >
          <RefreshCw />
          {t("重新解析")}
        </Button>
        {onOpen && (
          <Button
            size="sm"
            variant="ghost"
            disabled={none}
            onClick={() => onOpen(docs)}
          >
            <BookOpen />
            {t("打开")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={none}
          onClick={() => onExport(docs)}
        >
          <FileDown />
          {t("导出")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="sm" variant="ghost" disabled={none} />}
          >
            <FolderPlus />
            {t("分类")}
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-80 w-48">
            {flattenCategories(categoryTree(categories)).map((node) => (
              <DropdownMenuItem
                key={node.name}
                onClick={() => void addToCategory(docs, node.name)}
              >
                <span
                  className="truncate"
                  style={{ paddingLeft: node.depth * 12 }}
                >
                  {node.label}
                </span>
              </DropdownMenuItem>
            ))}
            {categories.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => onNewCategory(docs)}>
              <FolderPlus />
              {t("新建分类并放入…")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {category && (
          <Button
            size="sm"
            variant="ghost"
            disabled={none}
            onClick={() => void removeFromCategory(docs, category)}
          >
            <FolderMinus />
            {t("移出当前分类")}
          </Button>
        )}
        <Button
          size="icon-sm"
          aria-label={t("星标")}
          title={t("星标")}
          variant="ghost"
          disabled={none}
          onClick={() => void setStarred(docs, !docs.every((d) => d.favorite))}
        >
          <Star />
        </Button>
        {onExportCitations && (
          <Button
            size="icon-sm"
            aria-label={t("导出引用")}
            title={t("导出引用")}
            variant="ghost"
            disabled={none}
            onClick={() => onExportCitations(docs)}
          >
            <Quote />
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                size="icon-sm"
                aria-label={t("标签")}
                title={t("标签")}
                variant="ghost"
                disabled={none}
              />
            }
          >
            <Tag />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-80 w-48">
            {tags.map((tag) => (
              <DropdownMenuCheckboxItem
                key={tag}
                checked={docs.every((d) => hasTag(d, tag))}
                onCheckedChange={() => void toggleTagFor(docs, tag)}
              >
                <span className="truncate">#{tag}</span>
              </DropdownMenuCheckboxItem>
            ))}
            {tags.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => onNewTag(docs)}>
              <Tag />
              {t("新标签…")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          size="icon-sm"
          aria-label={t("移到回收站")}
          title={t("移到回收站")}
          variant="destructive-ghost"
          disabled={none}
          onClick={() => onTrash(docs)}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  );
}
