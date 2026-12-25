import { memo, useId } from "react";
import { ShieldQuestion } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { locale, t } from "../i18n";
import type { ChatSession, PendingAnswer } from "./chat-session";
import { workToolLabel } from "./tool-text";

// Bidirectional controls can disguise a suffix or change the apparent command.
// Don't apply Markdown, trace summaries or truncation to approval arguments.
function plain(text: string) {
  return text.replace(
    /\p{Bidi_Control}/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export const ToolApprovalCard = memo(function ToolApprovalCard({
  session,
  approval: { request, submitting, error },
}: {
  session: ChatSession;
  approval: NonNullable<PendingAnswer["approvals"]>[number];
}) {
  const titleId = useId();
  const { name, reason, args, deadline, canRemember } = request;
  const time = new Date(deadline).toLocaleTimeString(locale());
  const entries = Object.entries(args);
  return (
    <section
      aria-labelledby={titleId}
      aria-busy={!!submitting}
      className="my-2 grid min-w-0 gap-2 rounded-xl border bg-background p-3 text-sm leading-relaxed whitespace-normal wrap-anywhere"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <div
          id={titleId}
          role="status"
          className="flex min-w-0 items-center gap-1.5 font-medium"
        >
          <ShieldQuestion className="size-4 shrink-0" aria-hidden="true" />
          {t("确认工具调用")}
        </div>
        <time dateTime={deadline} className="text-xs text-muted-foreground">
          {t("{{time}} 前有效", { time })}
        </time>
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        {workToolLabel(name)}
        <code dir="ltr" className="whitespace-pre-wrap">
          {plain(name)}
        </code>
      </div>
      {reason && <p>{plain(t(reason, { skipInterpolation: true }))}</p>}
      <dl
        aria-label={t("调用参数")}
        className="grid max-h-52 min-w-0 gap-2 overflow-auto rounded-lg bg-muted p-2 font-mono text-[0.8125rem] whitespace-break-spaces"
        dir="ltr"
      >
        {entries.map(([key, value]) => (
          <div key={key} className="min-w-0">
            <dt className="text-muted-foreground">{plain(key)}</dt>
            <dd>
              {plain(
                typeof value === "string" && value
                  ? value
                  : JSON.stringify(value, null, 2),
              )}
            </dd>
          </div>
        ))}
        {!entries.length && (
          <div>
            <dt>{t("调用参数")}</dt>
            <dd>{"{}"}</dd>
          </div>
        )}
      </dl>
      {request.script && (
        <details className="min-w-0">
          <summary className="cursor-pointer text-xs">{t("查看脚本")}</summary>
          <pre
            dir="ltr"
            className="mt-1 max-h-52 overflow-auto rounded-lg bg-muted p-2 text-xs whitespace-pre-wrap"
          >
            {plain(request.script)}
          </pre>
        </details>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={submitting}
          onClick={() => void session.resolveApproval(request, "deny")}
        >
          {t("拒绝")}
        </Button>
        {canRemember && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={submitting}
            onClick={() => void session.resolveApproval(request, "session")}
          >
            {t("本会话记住此操作")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          disabled={submitting}
          onClick={() => void session.resolveApproval(request, "approve")}
        >
          {t("允许一次")}
        </Button>
      </div>
    </section>
  );
});
