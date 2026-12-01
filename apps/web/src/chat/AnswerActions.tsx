import { useEffect, useRef, useState } from "react";
import type { ChatTurnUsage } from "@neoread/core";
import { Check, Copy, FileDown, GitFork, NotebookPen, RotateCcw } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { copyText } from "./clipboard";

const messageTimeFormat = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
export const COPIED_HOLD_MS = 3000;

const compactTokens = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const detailNumber = new Intl.NumberFormat("zh-CN", {
  maximumFractionDigits: 1,
});

function AnswerUsage({ usage }: { usage: ChatTurnUsage }) {
  const {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
  } = usage;
  const percent =
    cachedInputTokens !== undefined && cachedInputTokens > 0 && inputTokens > 0
      ? Math.min(
          100,
          Math.max(0, Math.round((100 * cachedInputTokens) / inputTokens)),
        )
      : undefined;
  const details = [
    usage.model && `模型 ${usage.model}`,
    `输入 ${detailNumber.format(inputTokens)} tokens`,
    `输出 ${detailNumber.format(outputTokens)} tokens`,
    cachedInputTokens !== undefined &&
      `缓存读取 ${detailNumber.format(cachedInputTokens)} tokens`,
    cacheWriteInputTokens !== undefined &&
      `缓存写入 ${detailNumber.format(cacheWriteInputTokens)} tokens`,
    usage.elapsedMs && `耗时 ${detailNumber.format(usage.elapsedMs / 1000)} 秒`,
  ];
  return (
    <span title={details.filter(Boolean).join("\n")}>
      {compactTokens.format(totalTokens).toLowerCase()} tokens
      {percent !== undefined && ` · 缓存 ${percent}%`}
    </span>
  );
}

/** Copy, optional regenerate and time row under an answer. After a copy it stays up for 3s, then hides until the pointer leaves the answer. */
export function AnswerActions({
  content,
  timestamp,
  usage,
  onRegenerate,
  regenerateDisabled = false,
  onSaveToNote,
  noteTargets,
  onExportMarkdown,
  onFork,
  status,
}: {
  content: string;
  timestamp?: Date;
  usage?: ChatTurnUsage;
  onRegenerate?: () => void;
  regenerateDisabled?: boolean;
  onSaveToNote?: (documentId?: string) => Promise<void> | void;
  noteTargets?: { id: string; title: string }[];
  onExportMarkdown?: () => Promise<void> | void;
  onFork?: () => void;
  /** Failure or recovery text shown after the buttons; keeps the row visible. */
  status?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Counts copies so a repeated click restarts the hold and replays the check animation.
  const [copied, setCopied] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [exporting, setExporting] = useState(false);
  const saveNote = async (documentId?: string) => {
    if (!onSaveToNote || savingNote) return;
    setSavingNote(true);
    try {
      await onSaveToNote(documentId);
    } finally {
      setSavingNote(false);
    }
  };
  const exportMarkdown = async () => {
    if (!onExportMarkdown || exporting) return;
    setExporting(true);
    try {
      await onExportMarkdown();
    } finally {
      setExporting(false);
    }
  };
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(0);
      setDismissed(true);
    }, COPIED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    const message = dismissed && ref.current?.closest(".chat-message");
    if (!message) return;
    const reset = () => setDismissed(false);
    message.addEventListener("pointerleave", reset);
    return () => message.removeEventListener("pointerleave", reset);
  }, [dismissed]);
  return (
    <div
      ref={ref}
      className="chat-message-actions"
      data-copied={copied ? "" : undefined}
      data-dismissed={dismissed ? "" : undefined}
      data-status={status ? "" : undefined}
    >
      {content && (
        <Button
          size="icon-xs"
          variant="ghost"
          className="chat-copy-button"
          aria-label={copied ? "已复制" : "复制回答"}
          title={copied ? "已复制" : "复制回答"}
          onClick={async () => {
            if (!(await copyText(content))) return;
            setDismissed(false);
            setCopied((count) => count + 1);
          }}
        >
          {copied ? (
            <Check
              key={copied}
              aria-hidden="true"
              className="chat-copy-check text-emerald-600 dark:text-emerald-400"
            />
          ) : (
            <Copy aria-hidden="true" />
          )}
        </Button>
      )}
      {content && onSaveToNote && (
        noteTargets && noteTargets.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="保存为论文笔记"
                  title="保存为论文笔记"
                  disabled={savingNote}
                />
              }
            >
              <NotebookPen aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-w-72">
              {noteTargets.map((target) => (
                <DropdownMenuItem
                  key={target.id}
                  onClick={() => void saveNote(target.id)}
                >
                  <span className="truncate">{target.title}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="保存为论文笔记"
            title="保存为论文笔记"
            disabled={savingNote}
            onClick={() => void saveNote(noteTargets?.[0]?.id)}
          >
            <NotebookPen aria-hidden="true" />
          </Button>
        )
      )}
      {content && onExportMarkdown && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="导出带链接 Markdown"
          title="导出带链接 Markdown"
          disabled={exporting}
          onClick={() => void exportMarkdown()}
        >
          <FileDown aria-hidden="true" />
        </Button>
      )}
      {onFork && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="从此分支新会话"
          title="从此分支新会话"
          onClick={onFork}
        >
          <GitFork aria-hidden="true" />
        </Button>
      )}
      {onRegenerate && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="重新生成"
          title="重新生成"
          disabled={regenerateDisabled}
          onClick={onRegenerate}
        >
          <RotateCcw aria-hidden="true" />
        </Button>
      )}
      {status && (
        <span role="status" className="chat-action-status">
          {status}
        </span>
      )}
      {timestamp && !Number.isNaN(timestamp.getTime()) && (
        <time
          dateTime={timestamp.toISOString()}
          title={timestamp.toLocaleString()}
        >
          {messageTimeFormat.format(timestamp)}
        </time>
      )}
      {usage && <AnswerUsage usage={usage} />}
    </div>
  );
}
