import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, RotateCcw, StickyNote } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { locale, t } from "../i18n";
import { copyText } from "./clipboard";

const messageTimeFormat = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const userTimeFormat = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
// Chinese keeps the 24-hour clock on questions; English uses one 12-hour style.
const timeFormat = (userMessage: boolean) =>
  userMessage && locale() === "zh-CN" ? userTimeFormat : messageTimeFormat;
export const COPIED_HOLD_MS = 3000;

/** Copy, optional regenerate and time row. Only answers hide after the copy confirmation. */
export function AnswerActions({
  content,
  timestamp,
  userMessage = false,
  onRegenerate,
  regenerateDisabled = false,
  annotation,
  status,
}: {
  content: string;
  timestamp?: Date;
  userMessage?: boolean;
  onRegenerate?: () => void;
  regenerateDisabled?: boolean;
  /** Saves a quoted question and this answer as a note, or shows the saved one. */
  annotation?: { saved: boolean; busy?: boolean; onClick: () => void };
  /** Failure or recovery text shown after the buttons; keeps the row visible. */
  status?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Counts copies so a repeated click restarts the hold and replays the check animation.
  const [copied, setCopied] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(0);
      setDismissed(!userMessage);
    }, COPIED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [copied, userMessage]);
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
  const time = timestamp && !Number.isNaN(timestamp.getTime()) && (
    <time
      dateTime={timestamp.toISOString()}
      title={timestamp.toLocaleString(locale())}
    >
      {timeFormat(userMessage).format(timestamp)}
    </time>
  );
  return (
    <div
      ref={ref}
      className="chat-message-actions"
      data-copied={copied ? "" : undefined}
      data-dismissed={dismissed ? "" : undefined}
      data-status={status ? "" : undefined}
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
          data-saved={annotation.saved ? "" : undefined}
          className="chat-annotate-button"
          disabled={annotation.busy}
          onClick={annotation.onClick}
        >
          <StickyNote aria-hidden="true" />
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
      {!userMessage && time}
    </div>
  );
}
