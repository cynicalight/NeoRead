import { t } from "./i18n";
import { LayoutGrid, List, Trash2, X } from "lucide-react";
import type { Document } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@neoread/ui/components/select";
import { libraryTags, initialFilters, type LibraryFilters } from "./library";

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v);
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue>{options[value]}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {Object.entries(options).map(([value, text]) => (
          <SelectItem key={value} value={value}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
export function LibraryFilterBar({
  documents,
  filters,
  onChange,
  view,
  onViewChange,
  count,
}: {
  documents: Document[];
  filters: LibraryFilters;
  onChange: (value: LibraryFilters) => void;
  view: "grid" | "list";
  onViewChange: (value: "grid" | "list") => void;
  count: number;
}) {
  const tags = libraryTags(documents);
  const changed = filters.format !== "all" || filters.tags.length > 0;
  return (
    <div className="library-filter-bar">
      <Choice
        label={t("文件格式筛选")}
        value={filters.format}
        options={{ all: t("全部格式"), epub: "EPUB", pdf: "PDF" }}
        onChange={(format) => onChange({ ...filters, format })}
      />
      <Select
        multiple
        value={filters.tags}
        onValueChange={(tags) => onChange({ ...filters, tags })}
      >
        <SelectTrigger aria-label={t("标签筛选（同时包含所选标签）")}>
          <SelectValue>
            {filters.tags.length
              ? t("标签 · {{count}}", { count: filters.tags.length })
              : t("全部标签")}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {tags.length ? (
            tags.map((tag) => (
              <SelectItem key={tag.toLowerCase()} value={tag.toLowerCase()}>
                {tag}
              </SelectItem>
            ))
          ) : (
            <p className="p-3 text-sm text-muted-foreground">{t("暂无标签")}</p>
          )}
        </SelectContent>
      </Select>
      <Choice
        label={t("文档排序")}
        value={filters.sort}
        options={{
          recent: t("最近打开"),
          added: t("最近导入"),
          title: t("标题排序"),
        }}
        onChange={(sort) => onChange({ ...filters, sort })}
      />
      {changed && (
        <Button
          size="icon-sm"
          variant="destructive-ghost"
          aria-label={t("清除筛选")}
          title={t("清除筛选")}
          onClick={() => onChange({ ...initialFilters, sort: filters.sort })}
        >
          <Trash2 />
        </Button>
      )}
      <span className="text-xs text-muted-foreground" role="status">
        {t("{{count}} 份文档", { count })}
      </span>
      <div className="flex gap-1">
        <Button
          size="icon-sm"
          variant={view === "grid" ? "secondary" : "ghost"}
          aria-label={t("网格视图")}
          aria-pressed={view === "grid"}
          onClick={() => onViewChange("grid")}
        >
          <LayoutGrid />
        </Button>
        <Button
          size="icon-sm"
          variant={view === "list" ? "secondary" : "ghost"}
          aria-label={t("列表视图")}
          aria-pressed={view === "list"}
          onClick={() => onViewChange("list")}
        >
          <List />
        </Button>
      </div>
    </div>
  );
}
export function LibraryTagFilters({
  documents,
  filters,
  onChange,
}: {
  documents: Document[];
  filters: LibraryFilters;
  onChange: (value: LibraryFilters) => void;
}) {
  if (!filters.tags.length) return null;
  const tags = libraryTags(documents);
  return (
    <div className="library-tag-filters">
      <span className="text-xs text-muted-foreground">{t("同时包含")}</span>
      {filters.tags.map((tag) => (
        <Badge key={tag} variant="secondary">
          {tags.find((t) => t.toLowerCase() === tag) ?? tag}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("取消筛选 {{tag}}", { tag })}
            onClick={() =>
              onChange({
                ...filters,
                tags: filters.tags.filter((t) => t !== tag),
              })
            }
          >
            <X />
          </Button>
        </Badge>
      ))}
    </div>
  );
}
