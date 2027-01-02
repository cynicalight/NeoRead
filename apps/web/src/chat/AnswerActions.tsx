import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BookPlus,
  Check,
  Copy,
  CornerRightDown,
  CornerRightUp,
  RotateCcw,
  Save,
  StickyNote,
} from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import type { TokenCounts } from "@neoread/core";
import { locale, t } from "../i18n";
import { copyText } from "./clipboard";

// Questions and answers share one 12-hour time without date, e.g. "3:42 PM".
const messageTimeFormat = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
export const COPIED_HOLD_MS = 3000;

/** Copy, optional regenerate and time row. Only answers hide after the copy confirmation. */
export function AnswerActions({
  content,
  timestamp,
  usage,
  userMessage = false,
  onRegenerate,
  regenerateDisabled = false,
  annotation,
  paperNote,
  status,
}: {
  content: string;
  timestamp?: Date;
  usage?: TokenCounts;
  userMessage?: boolean;
  onRegenerate?: () => void;
  regenerateDisabled?: boolean;
  /** Saves a quoted question and this answer as a note, or shows the saved one. */
  annotation?: { saved: boolean; busy?: boolean; onClick: () => void };
  /** Appends this answer into a document's paper note. */
  paperNote?: {
    busy?: boolean;
    label?: string;
    onClick: () => Promise<boolean> | boolean;
  };
  /** Failure or recovery text shown after the buttons; keeps the row visible. */
  status?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  // Counts copies so a repeated click restarts the hold and replays the check animation.
  const [copied, setCopied] = useState(0);
  const [noteSaved, setNoteSaved] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(0);
      setDismissed(!userMessage);
    }, COPIED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [copied, userMessage]);
  useEffect(() => {
    if (!noteSaved) return;
    const timer = setTimeout(() => {
      setNoteSaved(0);
    }, COPIED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [noteSaved]);
  useEffect(() => {
    const message = dismissed && ref.current?.closest(".chat-message");
    if (!message) return;
    const reset = () => setDismissed(false);
    message.addEventListener("pointerleave", reset);
    return () => message.removeEventListener("pointerleave", reset);
  }, [dismissed]);
  const copyLabel = copied
    ? t("已复制")
    : userMessage
      ? t("复制消息")
      : t("复制回答");
  const paperNoteLabel = noteSaved
    ? t("已写入笔记")
    : (paperNote?.label ?? t("写入笔记"));
  const time = timestamp && !Number.isNaN(timestamp.getTime()) && (
    <time
      className="whitespace-nowrap"
      dateTime={timestamp.toISOString()}
      title={timestamp.toLocaleString(locale())}
    >
      {messageTimeFormat.format(timestamp)}
    </time>
  );
  return (
    <div
      ref={ref}
      className="chat-message-actions"
      data-copied={copied ? "" : undefined}
      data-note-saved={noteSaved ? "" : undefined}
      data-dismissed={dismissed ? "" : undefined}
      data-status={status ? "" : undefined}
      data-usage={usage ? "" : undefined}
    >
      {userMessage && time}
      {content && (
        <Button
          size="icon-xs"
          variant="ghost"
          className="chat-copy-button"
          aria-label={copyLabel}
          title={copyLabel}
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
      {annotation && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={annotation.saved ? t("查看批注") : t("记为批注")}
          title={annotation.saved ? t("查看批注") : t("记为批注")}
          className="chat-annotate-button"
          disabled={annotation.busy}
          onClick={annotation.onClick}
        >
          <StickyNote aria-hidden="true" />
        </Button>
      )}
      {paperNote && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={paperNoteLabel}
          title={paperNoteLabel}
          className="chat-paper-note-button"
          disabled={paperNote.busy}
          onClick={async () => {
            if (!(await paperNote.onClick()) || !mounted.current) return;
            setDismissed(false);
            setNoteSaved((count) => count + 1);
          }}
        >
          {noteSaved ? (
            <Check
              key={noteSaved}
              aria-hidden="true"
              className="chat-copy-check text-emerald-600 dark:text-emerald-400"
            />
          ) : (
            <BookPlus aria-hidden="true" />
          )}
        </Button>
      )}
      {onRegenerate && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t("重新生成")}
          title={t("重新生成")}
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
      {!userMessage && (time || usage) && (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 leading-snug tabular-nums">
          {time}
          {usage && <TurnUsage usage={usage} />}
        </span>
      )}
    </div>
  );
}

// Use the same K/M suffixes in both languages. The tooltip keeps exact counts.
const compactTokens = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 3,
});

function TurnUsage({ usage }: { usage: TokenCounts }) {
  const { inputTokens, outputTokens, totalTokens, cachedInputTokens } = usage;
  const written = usage.cacheWriteInputTokens ?? 0;
  // Stored input includes both cache reads and writes. A missing read count
  // means the split is unknown, not that the entire input missed the cache.
  const splitKnown =
    cachedInputTokens != null &&
    cachedInputTokens >= 0 &&
    written >= 0 &&
    cachedInputTokens + written <= inputTokens;
  const cached = splitKnown ? cachedInputTokens + written : null;
  const input = cached == null ? null : inputTokens - cached;
  const count = (value: number) => value.toLocaleString(locale());
  const detail = [
    input == null
      ? t("总输入 {{value}}", { value: count(inputTokens) })
      : t("非缓存输入 {{value}}", { value: count(input) }),
    t("输出 {{value}}", { value: count(outputTokens) }),
    t("缓存读取 {{value}}", {
      value: splitKnown ? count(cachedInputTokens) : t("未返回"),
    }),
    written > 0 &&
      written <= inputTokens &&
      t("缓存写入 {{value}}", { value: count(written) }),
    `${count(totalTokens)} tokens`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span
      role="img"
      aria-label={detail}
      title={detail}
      className="inline-flex flex-wrap items-center gap-x-2 gap-y-1"
    >
      <span className="inline-flex items-center gap-1">
        <CornerRightDown className="size-3" />
        {input == null ? "—" : compactTokens.format(input)}
      </span>
      <span className="inline-flex items-center gap-1">
        <CornerRightUp className="size-3" />
        {compactTokens.format(outputTokens)}
      </span>
      <span className="inline-flex items-center gap-1">
        <Save className="size-3" />
        {cached == null ? "—" : compactTokens.format(cached)}
      </span>
    </span>
  );
}
