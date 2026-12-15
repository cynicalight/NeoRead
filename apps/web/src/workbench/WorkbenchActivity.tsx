import { use, type ReactNode } from "react";
import { CheckCircle2, LoaderCircle } from "lucide-react";
import type { WorkbenchActivity } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { t } from "../i18n";
import { deliveryTime } from "./workbench-delivery";
import { ActivityContext, useActivityFeed } from "./workbench-activity";

export function WorkbenchActivityProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const feed = useActivityFeed(enabled);
  return <ActivityContext value={feed}>{children}</ActivityContext>;
}

export function WorkbenchTaskList({ onOpen }: { onOpen: () => void }) {
  const activity = use(ActivityContext);
  const items = activity?.data;
  const open = (item: WorkbenchActivity) => {
    activity?.setTarget({
      sessionId: item.sessionId,
      chatRunId: item.runId,
      messageId: item.questionId,
    });
    onOpen();
  };
  return (
    <>
      {activity?.error && (
        <p role="alert" className="p-2 text-xs text-destructive">
          {t("无法读取工作台任务")}
        </p>
      )}
      {!activity?.error && !items?.length && (
        <p className="p-2 text-sm text-muted-foreground">
          {items ? t("暂无任务") : t("正在加载任务…")}
        </p>
      )}
      {[false, true].map((completed) => {
        const group = items?.filter((item) => item.completed === completed);
        if (!group?.length) return null;
        const label = completed ? t("已完成未查看") : t("正在运行");
        return (
          <section key={label} aria-label={label}>
            <h3 className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-muted-foreground">
              {completed ? (
                <CheckCircle2 className="size-3.5" />
              ) : (
                <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
              )}
              {label} <span className="tabular-nums">{group.length}</span>
            </h3>
            {group.map((item) => (
              <Button
                key={item.runId}
                variant="ghost"
                className="h-auto w-full min-w-0 flex-col items-start gap-0.5 px-2 py-1.5 text-left"
                onClick={() => open(item)}
                title={[item.title, item.directory].filter(Boolean).join("\n")}
              >
                <span className="w-full truncate">{item.title}</span>
                <span className="flex w-full gap-2 text-xs font-normal text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">
                    {item.workspace || t("默认工作区")}
                  </span>
                  <time dateTime={item.startedAt}>
                    {deliveryTime(item.startedAt)}
                  </time>
                </span>
              </Button>
            ))}
          </section>
        );
      })}
    </>
  );
}
