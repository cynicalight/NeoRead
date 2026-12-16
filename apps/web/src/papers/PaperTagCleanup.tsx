import { useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import type { Document } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { useReaderStore } from "../store";
import { removeLibraryTag } from "./actions";
import { hasTag, tagKey } from "./model";
import { usePaperUI } from "./state";
import { t } from "../i18n";

export function PaperTagCleanup({
  documents,
  trash,
  tag,
  onClose,
  onLocate,
  finalFocus,
}: {
  documents: Document[];
  trash: Document[];
  tag: string | null;
  onClose: () => void;
  onLocate: (doc: Document, trashed: boolean) => void;
  finalFocus: () => HTMLElement | false;
}) {
  const [saving, setSaving] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const smart = useReaderStore(
    (s) => s.libraryPreferences.papers?.smartCategories,
  );
  const active = tag ? documents.filter((doc) => hasTag(doc, tag)) : [];
  const trashed = tag ? trash.filter((doc) => hasTag(doc, tag)) : [];
  const expectedDocumentIds = [...active, ...trashed].map((doc) => doc.id);
  const count = expectedDocumentIds.length;
  const referenced = tag
    ? (smart?.filter((category) => hasTag(category, tag)) ?? [])
    : [];

  async function remove() {
    if (!tag || !count || saving) return;
    setSaving(true);
    try {
      const { changed } = await removeLibraryTag(tag, expectedDocumentIds);
      const ui = usePaperUI.getState();
      if (hasTag(ui.tagFilter, tag)) {
        ui.setTagFilter({
          ...ui.tagFilter,
          tags: ui.tagFilter.tags.filter((t) => tagKey(t) !== tagKey(tag)),
        });
      }
      if (
        ui.view.startsWith("tag:") &&
        tagKey(ui.view.slice(4)) === tagKey(tag)
      )
        ui.setView("all");
      toast.success(
        t("已从 {{count}} 篇论文移除 #{{tag}}", { count: changed, tag }),
      );
      onClose();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={tag !== null}
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-md"
        showCloseButton={!saving}
        initialFocus={list}
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle>{t("移除标签 #{{tag}}", { tag })}</DialogTitle>
          <DialogDescription aria-live="polite">
            {t("有 {{count}} 篇论文用了这个标签", { count })}
            {trashed.length > 0 &&
              t("，其中 {{count}} 篇在回收站", { count: trashed.length })}
            {t("。移除后，论文和其他标签都会保留。")}
          </DialogDescription>
        </DialogHeader>
        <div
          ref={list}
          role="region"
          aria-label={t("相关论文和智能分类")}
          tabIndex={0}
          className="min-h-0 space-y-2 overflow-y-auto overscroll-contain"
        >
          {referenced.length > 0 && (
            <details className="break-words text-sm text-muted-foreground">
              <summary className="cursor-pointer">
                {t("{{count}} 个智能分类按这个标签筛选", {
                  count: referenced.length,
                })}
              </summary>
              <p className="mt-1">
                {t(
                  "这些分类会保留原来的筛选条件。移除标签后，分类里会暂时没有论文。",
                )}
              </p>
              <ul className="mt-1 list-disc ps-5">
                {referenced.map((category) => (
                  <li key={category.id}>{category.name}</li>
                ))}
              </ul>
            </details>
          )}
          {count ? (
            <ul className="divide-y divide-border">
              {[...active, ...trashed].map((doc, i) => (
                <li key={doc.id}>
                  <Button
                    variant="ghost"
                    className="h-auto min-h-8 w-full justify-start whitespace-normal text-left"
                    title={doc.title}
                    disabled={saving}
                    onClick={() => onLocate(doc, i >= active.length)}
                  >
                    <span className="min-w-0 flex-1 break-words">
                      {doc.title}
                    </span>
                    {i >= active.length && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t("回收站")}
                      </span>
                    )}
                    <ArrowUpRight
                      aria-hidden="true"
                      className="text-muted-foreground"
                    />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-2 text-sm text-muted-foreground">
              {t("没有带这个标签的论文")}
            </p>
          )}
        </div>
        <DialogFooter variant="action">
          <Button
            variant="destructive"
            disabled={!count || saving}
            onClick={() => void remove()}
          >
            {saving ? t("正在移除…") : t("确认移除")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
