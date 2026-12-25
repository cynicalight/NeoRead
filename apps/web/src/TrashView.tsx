import { t, locale } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { BookOpen, FileText, RotateCcw, Trash2 } from "lucide-react";
import type { Document } from "@neoread/core";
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
import { refreshTrash, useReaderStore, libraryMode } from "./store";
import { discardPaperNotes } from "./paper-note-state";
import { restoreLibraryDocuments } from "./library-actions";
import { notifyChatSessionsChanged } from "./chat/session-registry";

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
  const mode = useReaderStore((s) => libraryMode(s.libraryPreferences));
  const [purging, setPurging] = useState<Document[] | null>(null);
  const [clearChat, setClearChat] = useState(false);
  const [busy, setBusy] = useState(false);
  const purge = async () => {
    if (!purging) return;
    setBusy(true);
    try {
      if (purging.length === documents.length && purging.length > 1) {
        await api.emptyTrash(mode, clearChat);
        discardPaperNotes(purging.map((d) => d.id));
      } else {
        for (const d of purging) {
          await api.removeDocument(d.id, clearChat);
          discardPaperNotes([d.id]);
        }
      }
      notifyChatSessionsChanged(clearChat ? purging.map((d) => d.id) : undefined);
      toast.success(t("已彻底删除 {{count}} 份", { count: purging.length }));
      setPurging(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      await refreshTrash().catch(() => {});
    }
  };
  return (
    <section aria-label={t("回收站")} className="trash-view">
      <div className="trash-toolbar">
        <span className="text-sm text-muted-foreground">
          {t("{{count}} 份", { count: documents.length })}
        </span>
        <Button
          size="sm"
          variant="destructive-ghost"
          disabled={!documents.length}
          onClick={() => {
            setClearChat(false);
            setPurging(documents);
          }}
        >
          <Trash2 />
          {t("清空回收站")}
        </Button>
      </div>
      {!documents.length && (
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
              onClick={() => void restoreLibraryDocuments([d.id])}
            >
              <RotateCcw />
              {t("恢复")}
            </Button>
            <Button
              size="sm"
              variant="destructive-ghost"
              onClick={() => {
                setClearChat(false);
                setPurging([d]);
              }}
            >
              {t("彻底删除")}
            </Button>
          </li>
        ))}
      </ul>
      <AlertDialog
        open={!!purging}
        onOpenChange={(open) => {
          if (!open && !busy) setPurging(null);
        }}
      >
        <AlertDialogContent showCloseButton={!busy}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("彻底删除 {{count}} 份？", { count: purging?.length ?? 0 })}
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
              disabled={busy}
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
