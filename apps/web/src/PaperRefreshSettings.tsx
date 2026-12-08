import { useEffect, useRef, useState } from "react";
import { api, type PaperRefreshProgress } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { LoaderCircle } from "lucide-react";
import { refreshLibrary } from "./store";
import { t } from "./i18n";

export function PaperRefreshSettings({ open }: { open: boolean }) {
  const [progress, setProgress] = useState<PaperRefreshProgress | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const revision = useRef(0);
  const startPending = useRef(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    let polling = false;
    const poll = async () => {
      if (polling || startPending.current) return;
      polling = true;
      const current = revision.current;
      try {
        const next = await api.paperRefreshStatus();
        if (!active || current !== revision.current) return;
        if (running.current && next.status !== "running")
          void refreshLibrary().catch(() => {});
        running.current = next.status === "running";
        setProgress(next);
        setError("");
      } catch {
        if (active && current === revision.current)
          setError(t("无法读取任务状态，请稍后重试。"));
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      revision.current++;
      window.clearInterval(timer);
    };
  }, [open]);
  const start = async () => {
    if (startPending.current) return;
    startPending.current = true;
    // Invalidate reads started before this mutation and pause polling until it settles.
    const current = ++revision.current;
    setStarting(true);
    setError("");
    try {
      const next = await api.startPaperRefresh();
      if (current !== revision.current) return;
      running.current = next.status === "running";
      setProgress(next);
    } catch {
      if (current === revision.current)
        setError(t("无法启动任务，请稍后重试。"));
    } finally {
      startPending.current = false;
      setStarting(false);
    }
  };
  const busy = starting || progress?.status === "running";
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <h3 className="text-sm font-medium">{t("刷新论文信息")}</h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              "重新查询库中所有论文的标题、作者等信息。注意：查到的内容会覆盖你手动改过的信息，未查到的保留。",
            )}
          </p>
        </div>
        <Button
          variant="outline"
          className="shrink-0"
          disabled={busy || !progress}
          onClick={() => void start()}
        >
          {busy && (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" />
          )}
          {busy ? t("进行中…") : t("开始")}
        </Button>
      </div>

      {progress && progress.status !== "idle" && (
        <p role="status" className="text-xs text-muted-foreground">
          {progress.status === "running"
            ? t("正在处理")
            : progress.status === "interrupted"
              ? t("任务已中断")
              : t("处理完成")}
          {t("：{{processed}}/{{total}} 篇", {
            processed: progress.processed,
            total: progress.total,
            count: progress.total,
          })}
          {progress.failed > 0 &&
            t("，{{count}} 篇未完成", { count: progress.failed })}
          {progress.skipped > 0 &&
            t("，{{count}} 篇跳过", { count: progress.skipped })}
        </p>
      )}
      {error && (
        <p role="status" className="text-xs text-muted-foreground">
          {error}
        </p>
      )}
    </div>
  );
}
