import { useEffect, useState } from "react";
import { api } from "@neoread/api";
import type { WorkbenchArtifact, WorkbenchAutomationRun } from "@neoread/core";

export type WorkbenchThreadTarget = {
  sessionId: string;
  messageId?: string;
  chatRunId?: string;
};

export const artifactSourceLabel = {
  manual: null,
  agent: "Agent 生成",
  automation: "自动化任务",
} satisfies Record<WorkbenchArtifact["source"], string | null>;

export const automationRunStatus = {
  queued: "等待运行",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
} satisfies Record<WorkbenchAutomationRun["status"], string>;

export const automationRunTrigger = {
  schedule: "按计划",
  manual: "手动运行",
  "paper-import": "导入论文",
} satisfies Record<WorkbenchAutomationRun["trigger"], string>;

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});
export function deliveryTime(value?: string) {
  return value ? dateTime.format(new Date(value)) : "—";
}

type Feed<T> = { key: string; data?: T; error?: string };

export function useWorkbenchFeed<T>(
  key: string | undefined,
  load: (key: string, signal: AbortSignal) => Promise<T>,
  poll = false,
) {
  const [feed, setFeed] = useState<Feed<T>>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (key === undefined) return;
    const lifetime = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const data = await load(
          key,
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]),
        );
        if (!lifetime.signal.aborted) setFeed({ key, data });
      } catch (error) {
        if (!lifetime.signal.aborted)
          setFeed((previous) => ({
            key,
            data: previous?.key === key ? previous.data : undefined,
            error: error instanceof Error ? error.message : "无法读取工作台数据。",
          }));
      } finally {
        if (poll && !lifetime.signal.aborted)
          timer = setTimeout(() => void refresh(), 5000);
      }
    };
    void refresh();
    return () => {
      lifetime.abort();
      clearTimeout(timer);
    };
  }, [key, load, poll, revision]);
  return {
    data: feed?.key === key ? feed?.data : undefined,
    error: feed?.key === key ? feed?.error : undefined,
    refresh: () => setRevision((value) => value + 1),
  };
}

const loadArtifacts = (_key: string, signal: AbortSignal) =>
  api.workbenchArtifacts(signal);
const loadAutomations = (_key: string, signal: AbortSignal) =>
  api.workbenchAutomations(signal);
const loadSessionRuns = (sessionId: string, signal: AbortSignal) =>
  api.workbenchAutomationRunsForSession(sessionId, signal);

export function useWorkbenchArtifacts(active: boolean) {
  return useWorkbenchFeed(active ? "artifacts" : undefined, loadArtifacts, true);
}

export function useWorkbenchAutomationCatalog(active: boolean) {
  return useWorkbenchFeed(active ? "automations" : undefined, loadAutomations, true);
}

export function useWorkbenchSessionRuns(sessionId?: string) {
  return useWorkbenchFeed(sessionId, loadSessionRuns, true);
}
