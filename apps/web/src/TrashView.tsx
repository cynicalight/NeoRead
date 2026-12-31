import { t, locale } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { BookOpen, FileText, RotateCcw, Trash2 } from "lucide-react";
import type { Document, LibraryMode } from "@neoread/core";
import { api } from "@neoread/api";
import { toast } from "sonner";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@neoread/ui/components/alert-dialog";
import { refreshTrash, useReaderStore } from "./store";
import { discardPaperNotes } from "./paper-note-state";
import { restoreLibraryDocuments } from "./library-actions";
import { notifyChatSessionsChanged } from "./chat/session-registry";

function showTrashError(error: unknown) {
  toast.error(error instanceof Error ? error.message : String(error));
}

const deletedLabel = (value?: string) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString(locale(), {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
};

export function TrashView({
  documents,
  focusedId,
}: {
  documents: Document[];
  focusedId?: string | null;
}) {
  const target = useRef<HTMLLIElement>(null);
  useEffect(() => {
    target.current?.focus();
  }, [focusedId]);
  const status = useReaderStore((s) => s.trashStatus);
  const [confirmation, setConfirmation] = useState<{
    list: Document[];
    targets: Document[];
    library: LibraryMode;
  } | null>(null);
  const [clearChat, setClearChat] = useState(false);
  const [busy, setBusy] = useState(false);
  const disabled = busy || typeof status === "string";
  const confirm = (targets: Document[]) => {
    if (busy || typeof status === "string") return;
    setClearChat(false);
    setConfirmation({ list: documents, targets, library: status.library });
  };
  const restore = async (id: string) => {
    setBusy(true);
    try {
      await restoreLibraryDocuments([id]);
    } catch (e) {
      showTrashError(e);
    } finally {
      setBusy(false);
    }
  };
  const purge = async () => {
    const state = useReaderStore.getState();
    if (
      !confirmation ||
      disabled ||
      state.trashStatus !== status ||
      confirmation.list !== state.trash
    )
      return;
    const { targets, library } = confirmation;
    setBusy(true);
    try {
      if (targets.length > 1) await api.emptyTrash(library, clearChat);
      else if (targets[0])
        await api.purgeTrashedDocument(targets[0].id, clearChat);
      const ids = targets.map((d) => d.id);
      discardPaperNotes(ids);
      notifyChatSessionsChanged(clearChat ? ids : undefined);
      toast.success(t("已彻底删除 {{count}} 份", { count: targets.length }));
    } catch (e) {
      showTrashError(e);
    } finally {
      setConfirmation(null);
      await refreshTrash().catch(showTrashError);
      setBusy(false);
    }
  };
  return (
    <section aria-label={t("回收站")} className="trash-view">
      <div className="trash-toolbar">
        <span className="text-sm text-muted-foreground">
          {status === "loading" ? (
            t("加载中…")
          ) : status === "error" ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void refreshTrash().catch(showTrashError)}
            >
              {t("重试")}
            </Button>
          ) : (
            t("{{count}} 份", { count: documents.length })
          )}
        </span>
        <Button
          size="sm"
          variant="destructive-ghost"
          disabled={disabled || !documents.length}
          onClick={() => confirm(documents)}
        >
          <Trash2 />
          {t("清空回收站")}
        </Button>
      </div>
      {typeof status !== "string" && !documents.length && (
        <p className="py-16 text-center text-sm text-muted-foreground">
          {t("回收站是空的")}
        </p>
      )}
      <ul className="trash-list">
        {documents.map((d) => (
          <li
            key={d.id}
            className="trash-row focus:bg-muted"
            data-trash-id={d.id}
            tabIndex={focusedId === d.id ? -1 : undefined}
            ref={focusedId === d.id ? target : undefined}
          >
            {d.type === "epub" ? <BookOpen /> : <FileText />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm" title={d.title}>
                {d.title}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {[
                  d.author,
                  deletedLabel(d.deletedAt) &&
                    t("{{time}} 删除", { time: deletedLabel(d.deletedAt) }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => void restore(d.id)}
            >
              <RotateCcw />
              {t("恢复")}
            </Button>
            <Button
              size="sm"
              variant="destructive-ghost"
              disabled={disabled}
              onClick={() => confirm([d])}
            >
              {t("彻底删除")}
            </Button>
          </li>
        ))}
      </ul>
      <AlertDialog
        open={typeof status !== "string" && confirmation?.list === documents}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmation(null);
        }}
      >
        <AlertDialogContent showCloseButton={!busy}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("彻底删除 {{count}} 份？", {
                count: confirmation?.targets.length ?? 0,
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "彻底删除后，批注和笔记无法恢复。默认保留会话及其中的原文摘录，电脑里的原文件不受影响。",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={clearChat}
              onCheckedChange={setClearChat}
              disabled={busy}
            />
            {t("同时删除以这些文档为当前文档的问答，保留其他轮次")}
          </label>
          <AlertDialogFooter variant="action">
            <AlertDialogAction
              variant="destructive"
              disabled={disabled}
              onClick={() => void purge()}
            >
              {busy ? t("删除中…") : t("彻底删除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
