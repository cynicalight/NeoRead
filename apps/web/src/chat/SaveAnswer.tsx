import { useRef, useState } from "react";
import { NotebookPen } from "lucide-react";
import { toast } from "sonner";
import type { Message, ToolActivity } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { useReaderStore } from "../store";
import { getPaperNote } from "../paper-note-state";
import { t } from "../i18n";
import { answerNote } from "./answer-note";

export function SaveAnswer({
  message,
  tools,
}: {
  message: Message;
  tools?: ToolActivity[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const documents = useReaderStore((s) => (open ? s.documents : undefined));
  const resources = open
    ? (tools?.flatMap((t) => t.resources ?? []) ?? [])
    : [];
  const related = new Set([
    message.documentId,
    ...resources.map((r) => r.documentId),
  ]);
  const papers = documents
    ?.filter(
      (d) =>
        d.library === "papers" &&
        d.title.toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => Number(related.has(b.id)) - Number(related.has(a.id)))
    .slice(0, 30);

  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (!value) setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={saving}
            aria-label={t("保存到论文笔记")}
            title={t("保存到论文笔记")}
          />
        }
      >
        <NotebookPen />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        initialFocus={search}
        className="w-72 max-w-[calc(100vw-2rem)]"
      >
        <PopoverTitle>{t("追加到论文笔记")}</PopoverTitle>
        <Input
          ref={search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("搜索论文标题")}
          aria-label={t("搜索论文标题")}
        />
        <div className="max-h-60 overflow-y-auto">
          {papers?.length ? (
            papers.map((paper) => (
              <Button
                key={paper.id}
                size="sm"
                variant="ghost"
                disabled={saving}
                className="w-full justify-start"
                title={paper.title}
                onClick={async () => {
                  setSaving(true);
                  try {
                    await getPaperNote(paper.id).append(
                      answerNote(message, resources),
                    );
                    setOpen(false);
                    setQuery("");
                    toast.success(t("已追加到论文笔记"));
                  } catch (error) {
                    toast.error(
                      error instanceof Error
                        ? error.message
                        : t("笔记保存失败，请重试"),
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                <span className="truncate">{paper.title}</span>
                {related.has(paper.id) && (
                  <span className="ml-auto text-xs text-muted-foreground">
                    {message.documentId === paper.id
                      ? t("当前论文")
                      : t("来源")}
                  </span>
                )}
              </Button>
            ))
          ) : (
            <p className="p-2 text-sm text-muted-foreground">
              {t("没有匹配的论文")}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
