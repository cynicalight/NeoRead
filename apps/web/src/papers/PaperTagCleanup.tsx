import { useId, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import type { Document } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { useReaderStore } from "../store";
import { changePaperLibraryTag, replacePaperTag } from "./actions";
import { hasTag, tagKey } from "./model";
import { usePaperUI } from "./state";
import { t } from "../i18n";

export type PaperTagChange = { tag: string; kind: "rename" | "remove" };

export function PaperTagCleanup({
  documents,
  trash,
  change,
  onClose,
  onLocate,
  finalFocus,
}: {
  documents: Document[];
  trash: Document[];
  change: PaperTagChange | null;
  onClose: () => void;
  onLocate: (doc: Document, trashed: boolean) => void;
  finalFocus: () => HTMLElement | false;
}) {
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [nameError, setNameError] = useState("");
  const formId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const tag = change?.tag;
  const renaming = change?.kind === "rename";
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

  function resetDraft() {
    setDraft(null);
    setNameError("");
  }

  function close() {
    resetDraft();
    onClose();
  }

  async function save() {
    const to = renaming ? (draft ?? tag)?.trim() : undefined;
    if (!tag || !count || saving || to === tag) return;
    if (to !== undefined) {
      let error = "";
      if (!to || [...to].length > 40 || /\p{Cc}/u.test(to))
        error = t("标签名需要 1 到 40 个字符，不能含有换行符等控制字符");
      else if (
        tagKey(to) !== tagKey(tag) &&
        (documents.some((doc) => hasTag(doc, to)) ||
          trash.some((doc) => hasTag(doc, to)))
      )
        error = t("已经有这个标签了，请换个名字");
      if (error) {
        setNameError(error);
        nameInput.current?.focus();
        return;
      }
    }
    setSaving(true);
    try {
      const { changed } = await changePaperLibraryTag(
        tag,
        to,
        expectedDocumentIds,
      );
      const ui = usePaperUI.getState();
      if (hasTag(ui.tagFilter, tag)) {
        const seen = new Set<string>();
        ui.setTagFilter({
          ...ui.tagFilter,
          tags: replacePaperTag(ui.tagFilter.tags, tag, to).filter((label) => {
            const key = tagKey(label);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }),
        });
      }
      if (
        ui.view.startsWith("tag:") &&
        tagKey(ui.view.slice(4)) === tagKey(tag)
      )
        ui.setView(to ? `tag:${to}` : "all");
      toast.success(
        to
          ? t("已将 {{count}} 篇论文上的 #{{tag}} 改为 #{{to}}", {
              count: changed,
              tag,
              to,
            })
          : t("已从 {{count}} 篇论文移除 #{{tag}}", { count: changed, tag }),
      );
      close();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={change !== null}
      onOpenChange={(next) => {
        if (!next && !saving) close();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-md"
        showCloseButton={!saving}
        initialFocus={renaming ? nameInput : list}
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle>
            {renaming
              ? t("重命名标签 #{{tag}}", { tag })
              : t("移除标签 #{{tag}}", { tag })}
          </DialogTitle>
          <DialogDescription aria-live="polite">
            {t("有 {{count}} 篇论文用了这个标签", { count })}
            {trashed.length > 0 &&
              t("，其中 {{count}} 篇在回收站", { count: trashed.length })}
            {!renaming && t("。移除后，论文和其他标签都会保留。")}
          </DialogDescription>
          {renaming && (
            <form
              id={formId}
              className="mt-2 space-y-1.5"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <label className="text-sm" htmlFor={`${formId}-name`}>
                {t("新标签名")}
              </label>
              <Input
                ref={nameInput}
                id={`${formId}-name`}
                value={draft ?? tag ?? ""}
                onFocus={(event) => event.currentTarget.select()}
                required
                disabled={saving}
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? `${formId}-error` : undefined}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setNameError("");
                }}
              />
              {nameError && (
                <p
                  id={`${formId}-error`}
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {nameError}
                </p>
              )}
            </form>
          )}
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
                {renaming
                  ? t("改名后，这些分类会按新标签筛选。")
                  : t(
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
                    onClick={() => {
                      resetDraft();
                      onLocate(doc, i >= active.length);
                    }}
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
          {renaming ? (
            <Button
              type="submit"
              form={formId}
              disabled={!count || saving || (draft ?? tag)?.trim() === tag}
            >
              {saving ? t("正在改名…") : t("确认改名")}
            </Button>
          ) : (
            <Button
              variant="destructive"
              disabled={!count || saving}
              onClick={() => void save()}
            >
              {saving ? t("正在移除…") : t("确认移除")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
