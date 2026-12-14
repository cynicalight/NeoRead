import {
  createContext,
  use,
  useEffect,
  useState,
  type RefObject,
} from "react";
import { api, type WorkbenchActivity } from "@neoread/api";
import type { Message } from "@neoread/core";
import { toast } from "sonner";
import { t } from "../i18n";
import {
  useWorkbenchFeed,
  type WorkbenchThreadTarget,
} from "./workbench-delivery";

interface ActivityFeed {
  data?: WorkbenchActivity[];
  error?: string;
  refresh: () => void;
  target?: WorkbenchThreadTarget;
  setTarget: (target?: WorkbenchThreadTarget) => void;
}
const loadActivity = (_key: string, signal: AbortSignal) =>
  api.workbenchActivity(signal);

export function useActivityFeed(enabled: boolean) {
  const feed = useWorkbenchFeed(
    enabled ? "activity" : undefined,
    loadActivity,
    true,
  );
  const [target, setTarget] = useState<WorkbenchThreadTarget>();
  return { ...feed, target, setTarget };
}

export const ActivityContext = createContext<ActivityFeed | null>(null);

// Opening the launcher or selecting a tab is not a read receipt. Wait for the
// saved answer to this exact turn to intersect the foreground conversation.
export function useViewedTask(
  host: RefObject<HTMLDivElement | null>,
  sessionId: string | undefined,
  messages: Message[],
  target: WorkbenchThreadTarget | undefined,
) {
  const activity = use(ActivityContext);
  const items = activity?.data;
  const refresh = activity?.refresh;
  useEffect(() => {
    if (!sessionId || !items?.length || !host.current) return;
    const index = target
      ? messages.findIndex(
          (message) =>
            message.id === target.messageId ||
            (target.chatRunId && message.chatRun?.id === target.chatRunId),
        )
      : messages.length - 1;
    if (index < 0) return;
    const question =
      messages[index]?.role === "user" ? messages[index] : messages[index - 1];
    const answer =
      messages[index]?.role === "assistant"
        ? messages[index]
        : messages[index + 1];
    const run = question?.chatRun;
    if (
      !run ||
      run.status !== "completed" ||
      answer?.role !== "assistant" ||
      !items.some(
        (item) =>
          item.completed &&
          item.sessionId === sessionId &&
          item.runId === run.id,
      )
    )
      return;
    const row = host.current.querySelector(
      `[data-message-id="${CSS.escape(answer.id)}"]`,
    );
    if (!row) return;
    let disposed = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (
        disposed ||
        !entry?.isIntersecting ||
        document.hidden ||
        !document.hasFocus()
      )
        return;
      observer.disconnect();
      disposed = true;
      void api.dismissWorkbenchActivity(run.id).then(refresh, () => {
        toast.error(t("无法保存任务查看状态"));
      });
    });
    const observe = () => {
      observer.disconnect();
      if (!disposed && !document.hidden && document.hasFocus())
        observer.observe(row);
    };
    observe();
    window.addEventListener("focus", observe);
    document.addEventListener("visibilitychange", observe);
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("focus", observe);
      document.removeEventListener("visibilitychange", observe);
    };
  }, [host, sessionId, messages, target, items, refresh]);
}
