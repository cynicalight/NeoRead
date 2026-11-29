import {
  cloneElement,
  useRef,
  useState,
  type ReactElement,
  type ComponentProps,
} from "react";
import { Pencil, X } from "lucide-react";
import type { Document, Processing } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { matchTagBoard } from "../library";
import { filterPapers, paperTags, tagKey } from "./model";
import { useReaderStore } from "../store";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { PaperTagCleanup, type PaperTagChange } from "./PaperTagCleanup";
import { usePaperUI } from "./state";
import { pickedStyle } from "../picked";
import { t } from "../i18n";

interface Props {
  documents: Document[];
  jobs: Map<string, Processing>;
  trash: Document[];
  onLocate: (doc: Document, trashed: boolean) => void;
}

/** Temporary conditions opened from the table tag column. */
function PaperTagFilter({
  documents,
  jobs,
  trash,
  onEdit,
}: Omit<Props, "onLocate"> & { onEdit: (change: PaperTagChange) => void }) {
  const [allTags, setAllTags] = useState(false);
  const { tagFilter, setTagFilter, view, query: textQuery } = usePaperUI();
  const prefs = useReaderStore((s) => s.libraryPreferences.papers) || {};
  const scope = filterPapers(documents, view, textQuery, "title", jobs, {
    subcategories: prefs.subcategoryItems !== false,
    smart: prefs.smartCategories,
    notDuplicates: prefs.notDuplicates,
  });
  const selected = new Set(tagFilter.tags.map((tag) => tagKey(tag)));
  const libraryTags = paperTags([...documents, ...trash]);
  const libraryKeys = new Set(libraryTags.map((tag) => tagKey(tag)));
  const options = paperTags([
    ...(allTags ? [{ tags: libraryTags }] : scope),
    { tags: tagFilter.tags },
  ]);
  const optionsByKey = new Map(options.map((tag) => [tagKey(tag), tag]));
  const counted =
    tagFilter.match === "all" ? matchTagBoard(scope, tagFilter, tagKey) : scope;
  const counts = new Map<string, number>();
  for (const doc of counted)
    for (const tag of new Set(doc.tags.map((tag) => tagKey(tag))))
      counts.set(tag, (counts.get(tag) || 0) + 1);
  return (
    <section className="paper-tag-filter" aria-label={t("标签筛选")}>
      <div className="flex items-center justify-between gap-1">
        <div
          className="paper-tag-match"
          role="group"
          aria-label={t("标签匹配方式")}
        >
          {(
            [
              ["all", t("全部 AND")],
              ["any", t("任一 OR")],
            ] as const
          ).map(([match, label]) => (
            <Button
              key={match}
              variant="ghost"
              size="xs"
              aria-pressed={tagFilter.match === match}
              onClick={() => setTagFilter({ ...tagFilter, match })}
            >
              {label}
            </Button>
          ))}
        </div>
        <Button
          size="xs"
          variant={allTags ? "secondary" : "ghost"}
          aria-pressed={allTags}
          title={t("显示论文库的所有标签，包括回收站")}
          onClick={() => setAllTags(!allTags)}
        >
          {t("显示全部标签")}
        </Button>
      </div>
      <ToggleGroup
        multiple
        size="sm"
        variant="outline"
        className="paper-tag-options flex-wrap justify-start"
        aria-label={t("可选标签")}
        value={[...selected]}
        onValueChange={(value: string[]) =>
          setTagFilter({
            ...tagFilter,
            tags: value
              .map((key) => optionsByKey.get(key))
              .filter((tag) => tag !== undefined),
          })
        }
      >
        {options.map((tag) => {
          const key = tagKey(tag);
          const active = selected.has(key);
          const count = counts.get(key) || 0;
          return (
            <div key={key} className="paper-tag-actions">
              <ToggleGroupItem
                value={key}
                className={`paper-tag-option max-w-full px-2 text-xs ${pickedStyle}`}
                aria-label={t("筛选标签 {{tag}}", { tag })}
                disabled={!active && !count}
                title={tag}
              >
                <span className="min-w-0 truncate">#{tag}</span>
                <span
                  className="tabular-nums text-muted-foreground"
                  title={
                    tagFilter.match === "all"
                      ? t("当前结果篇数")
                      : t("当前分类与搜索中的篇数")
                  }
                >
                  {count}
                </span>
              </ToggleGroupItem>
              {libraryKeys.has(key) && (
                <>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="paper-tag-action paper-tag-remove"
                    aria-label={t("从论文库移除标签 #{{tag}}", { tag })}
                    title={t("从论文库移除标签 #{{tag}}", { tag })}
                    onClick={() => onEdit({ tag, kind: "remove" })}
                  >
                    <X aria-hidden="true" className="relative size-2" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="paper-tag-action paper-tag-rename"
                    aria-label={t("重命名标签 #{{tag}}", { tag })}
                    title={t("重命名标签 #{{tag}}", { tag })}
                    onClick={() => onEdit({ tag, kind: "rename" })}
                  >
                    <Pencil aria-hidden="true" className="relative size-2" />
                  </Button>
                </>
              )}
            </div>
          );
        })}
      </ToggleGroup>
      {!options.length && (
        <p className="px-1 py-2 text-xs text-muted-foreground">
          {t("当前范围暂无标签")}
        </p>
      )}
    </section>
  );
}

export function PaperTagFilterButton({
  documents,
  jobs,
  trash,
  onLocate,
  trigger,
}: Props & {
  trigger?: ReactElement<ComponentProps<typeof Button>>;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<PaperTagChange | null>(null);
  const locating = useRef(false);
  const column = useRef<HTMLButtonElement>(null);
  const count = usePaperUI((s) => s.tagFilter.tags.length);
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          ref={column}
          render={
            trigger ? (
              cloneElement(trigger, {
                "aria-label": t("按标签筛选"),
                variant: count ? "secondary" : "ghost",
              })
            ) : (
              <Button
                variant={count ? "secondary" : "ghost"}
                size="xs"
                className="max-w-full min-w-0 px-1.5"
                aria-label={t("按标签筛选")}
                title={
                  count
                    ? t("筛选标签 · 已选 {{count}} 个", { count })
                    : t("筛选标签")
                }
              />
            )
          }
        >
          <span className="truncate">{t("标签")}</span>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-64"
          aria-label={t("标签筛选条件")}
          finalFocus={editing ? false : undefined}
        >
          <PaperTagFilter
            documents={documents}
            jobs={jobs}
            trash={trash}
            onEdit={(change) => {
              locating.current = false;
              setOpen(false);
              setEditing(change);
            }}
          />
        </PopoverContent>
      </Popover>
      <PaperTagCleanup
        documents={documents}
        trash={trash}
        change={editing}
        onClose={() => setEditing(null)}
        onLocate={(doc, trashed) => {
          locating.current = true;
          setEditing(null);
          onLocate(doc, trashed);
        }}
        finalFocus={() =>
          locating.current ? false : (column.current ?? false)
        }
      />
    </>
  );
}
