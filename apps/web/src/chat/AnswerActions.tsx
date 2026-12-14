import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, RotateCcw } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import type { TokenCounts } from "@neoread/core";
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
  usage,
  userMessage = false,
  onRegenerate,
  regenerateDisabled = false,
  status,
}: {
  content: string;
  timestamp?: Date;
  usage?: TokenCounts;
  userMessage?: boolean;
  onRegenerate?: () => void;
  regenerateDisabled?: boolean;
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
        <span className="tabular-nums">
          {time}
          {time && usage && " · "}
          {usage && <TurnUsage usage={usage} />}
        </span>
      )}
    </div>
  );
}

function TurnUsage({ usage }: { usage: TokenCounts }) {
  const { inputTokens, outputTokens, totalTokens, cachedInputTokens } = usage;
  const cache =
    cachedInputTokens != null &&
    inputTokens > 0 &&
    cachedInputTokens <= inputTokens;
  const count = (value: number) => value.toLocaleString(locale());
  const detail = [
    t("输入 {{value}}", { value: count(inputTokens) }),
    t("输出 {{value}}", { value: count(outputTokens) }),
    cache && t("缓存读取 {{value}}", { value: count(cachedInputTokens) }),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span title={detail}>
      {count(totalTokens)} tokens
      {cache &&
        " · " +
          t("命中 {{percent}}%", {
            percent: Math.round((cachedInputTokens / inputTokens) * 100),
          })}
    </span>
  );
}
