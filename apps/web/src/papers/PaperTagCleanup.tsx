import { useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import { api } from "@neoread/api";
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
import { refreshLibrary, refreshTrash, useReaderStore } from "../store";
import { hasTag } from "./model";
import { usePaperUI } from "./state";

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
  const cancel = useRef<HTMLButtonElement>(null);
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
      const { changed } = await api.changeLibraryTag(
        "papers",
        tag,
        undefined,
        expectedDocumentIds,
      );
      const ui = usePaperUI.getState();
      if (hasTag(ui.tagFilter, tag)) {
        ui.setTagFilter({
          ...ui.tagFilter,
          tags: ui.tagFilter.tags.filter(
            (t) => t.toLowerCase() !== tag.toLowerCase(),
          ),
        });
      }
      if (ui.view.toLowerCase() === `tag:${tag.toLowerCase()}`)
        ui.setView("all");
      toast.success(`已从 ${changed} 篇论文移除标签“${tag}”`);
      onClose();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      // A conflict leaves the dialog open with the refreshed document list.
      await Promise.all([refreshLibrary(), refreshTrash()]).catch(() =>
        toast.error("无法刷新论文库"),
      );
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
        initialFocus={cancel}
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle>移除标签「{tag}」</DialogTitle>
          <DialogDescription aria-live="polite">
            涉及 {count} 篇论文
            {trashed.length > 0 && `（回收站中有 ${trashed.length} 篇）`}
            。论文与其他标签会保留。
          </DialogDescription>
        </DialogHeader>
        <div
          role="region"
          aria-label="标签与影响范围"
          tabIndex={0}
          className="min-h-0 space-y-2 overflow-y-auto overscroll-contain"
        >
          {referenced.length > 0 && (
            <details className="break-words text-sm text-muted-foreground">
              <summary className="cursor-pointer">
                {referenced.length} 个智能分类使用此标签
              </summary>
              <p className="mt-1">
                移除后，这些分类仍会按此标签筛选，暂时不会匹配任何论文。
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
                        回收站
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
              已没有论文使用此标签
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            ref={cancel}
            variant="outline"
            disabled={saving}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            disabled={!count || saving}
            onClick={() => void remove()}
          >
            {saving ? "正在移除…" : "确认移除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
