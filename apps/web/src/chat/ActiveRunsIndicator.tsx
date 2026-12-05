import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, LoaderCircle, Square } from "lucide-react";
import { api } from "@neoread/api";
import type { ActiveChatRun } from "@neoread/core";
import { Badge } from "@neoread/ui/components/badge";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { toast } from "sonner";

export const CHAT_RUNS_CHANGED_EVENT = "neoread:chat-runs-changed";

export function notifyChatRunsChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHAT_RUNS_CHANGED_EVENT));
  }
}

function formatElapsed(startedAt: string, nowMs: number) {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "";
  const seconds = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  return `${mins}m ${seconds % 60}s`;
}

export function ActiveRunsIndicator({
  onOpenRun,
  pollMs = 4000,
}: {
  onOpenRun: (run: ActiveChatRun) => void;
  pollMs?: number;
}) {
  const [runs, setRuns] = useState<ActiveChatRun[]>([]);
  const [maxConcurrency, setMaxConcurrency] = useState(4);
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await api.activeChatRuns(signal);
      if (signal?.aborted) return;
      setRuns(res.runs ?? []);
      if (res.maxConcurrency > 0) setMaxConcurrency(res.maxConcurrency);
      setNowMs(Date.now());
    } catch {
      // Ignore transient background polling errors.
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const controller = new AbortController();
    void refresh(controller.signal);

    const schedule = () => {
      clearInterval(timer);
      if (typeof document !== "undefined" && document.hidden) return;
      timer = setInterval(() => void refresh(controller.signal), pollMs);
    };
    schedule();

    const onChanged = () => void refresh(controller.signal);
    const onVisibility = () => {
      if (!document.hidden) void refresh(controller.signal);
      schedule();
    };
    window.addEventListener(CHAT_RUNS_CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onChanged);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener(CHAT_RUNS_CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onChanged);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pollMs, refresh]);

  const stopRun = async (run: ActiveChatRun) => {
    if (stopping[run.id]) return;
    setStopping((prev) => ({ ...prev, [run.id]: true }));
    try {
      await api.stopActiveChatRun(run.id);
      await refresh();
      notifyChatRunsChanged();
    } catch (error) {
      toast.error((error as Error).message || "停止失败");
    } finally {
      setStopping((prev) => {
        const next = { ...prev };
        delete next[run.id];
        return next;
      });
    }
  };

  if (!runs.length) return null;

  return (
    <div className="fixed bottom-4 left-4 z-40">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 rounded-full bg-background/95 shadow-sm backdrop-blur"
              aria-label={`运行中的 AI 任务 ${runs.length}/${maxConcurrency}`}
            />
          }
        >
          <LoaderCircle
            className="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span className="text-xs font-medium">
            AI 运行中 {runs.length}/{maxConcurrency}
          </span>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="top"
          className="w-80 p-2"
          aria-label="运行中的 AI 任务"
        >
          <div className="mb-1.5 flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span>运行中任务</span>
            <span>
              槽位 {runs.length}/{maxConcurrency}
            </span>
          </div>
          <div className="max-h-64 space-y-1 overflow-auto">
            {runs.map((run) => {
              const title =
                run.sessionTitle ||
                run.documentTitle ||
                (run.kind === "library" ? "书库会话" : "文档对话");
              const subtitle =
                run.kind === "document" && run.documentTitle
                  ? run.documentTitle
                  : run.provider;
              const elapsed = formatElapsed(run.startedAt, nowMs);
              return (
                <div
                  key={run.id}
                  className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-2 py-1.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Badge variant="secondary" className="shrink-0 px-1 py-0 text-[10px]">
                        {run.kind === "library" ? "书库" : "文档"}
                      </Badge>
                      <span className="truncate font-medium" title={title}>
                        {title}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className="truncate">{subtitle}</span>
                      {elapsed && <span className="shrink-0">· {elapsed}</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`跳转到 ${title}`}
                      title="跳转到对应会话"
                      onClick={() => {
                        setOpen(false);
                        onOpenRun(run);
                      }}
                    >
                      <ArrowUpRight className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`停止 ${title}`}
                      title="停止运行"
                      disabled={stopping[run.id]}
                      onClick={() => void stopRun(run)}
                    >
                      <Square className="size-3" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
