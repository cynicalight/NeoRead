import { createContext, use, useEffect, useState, type RefObject } from "react";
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

// Navigation picks a scroll destination, not which answers can be read.
// Watch each saved, unseen answer in the foreground conversation independently.
export function useViewedTask(
  host: RefObject<HTMLDivElement | null>,
  sessionId: string | undefined,
  messages: Message[],
) {
  const activity = use(ActivityContext);
  const items = activity?.data;
  const refresh = activity?.refresh;
  useEffect(() => {
    if (!sessionId || !items?.length || !host.current) return;
    const unseen = new Set<string>();
    for (const item of items) {
      if (item.completed && item.sessionId === sessionId)
        unseen.add(item.runId);
    }
    if (!unseen.size) return;

    const answers = new Map<string, string>();
    for (const [index, question] of messages.entries()) {
      const answer = messages[index + 1];
      const run = question.chatRun;
      if (
        question.role === "user" &&
        run?.status === "completed" &&
        unseen.has(run.id) &&
        answer?.role === "assistant"
      ) {
        answers.set(answer.id, run.id);
      }
    }
    if (!answers.size) return;
    const rows = new Map<Element, string>();
    for (const row of host.current.querySelectorAll<HTMLElement>(
      "[data-message-id]",
    )) {
      const runId = answers.get(row.dataset.messageId ?? "");
      if (runId) rows.set(row, runId);
    }
    if (!rows.size) return;

    // Opening a long transcript can expose its first answer for one frame
    // before the reader scrolls to the latest turn or a requested jump.
    const visible = new Set<Element>();
    let timer: number | undefined;
    const acknowledge = () => {
      if (document.hidden || !document.hasFocus()) return;
      const receipts = [];
      for (const row of visible) {
        const runId = rows.get(row);
        if (!runId) continue;
        observer.unobserve(row);
        rows.delete(row);
        receipts.push(api.dismissWorkbenchActivity(runId));
      }
      visible.clear();
      void Promise.allSettled(receipts).then((results) => {
        if (results.some((result) => result.status === "rejected"))
          toast.error(t("无法保存任务查看状态"));
        if (results.some((result) => result.status === "fulfilled")) refresh?.();
      });
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (document.hidden || !document.hasFocus()) return;
        for (const entry of entries) {
          if (!rows.has(entry.target)) continue;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.001)
            visible.add(entry.target);
          else visible.delete(entry.target);
        }
        window.clearTimeout(timer);
        if (visible.size) timer = window.setTimeout(acknowledge, 250);
      },
      { threshold: 0.001 },
    );
    const observe = () => {
      window.clearTimeout(timer);
      visible.clear();
      observer.disconnect();
      if (!document.hidden && document.hasFocus()) {
        for (const row of rows.keys()) observer.observe(row);
      }
    };
    observe();
    window.addEventListener("focus", observe);
    document.addEventListener("visibilitychange", observe);
    return () => {
      window.clearTimeout(timer);
      rows.clear();
      observer.disconnect();
      window.removeEventListener("focus", observe);
      document.removeEventListener("visibilitychange", observe);
    };
  }, [host, sessionId, messages, items, refresh]);
}
