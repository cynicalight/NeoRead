import { t } from "./i18n";
import { translationDetail } from "./translation/failure";
import { useEffect, useRef, useState } from "react";
import { Check, ImageIcon, ScanLine, RefreshCw, Languages } from "lucide-react";
import type { Processing } from "@neoread/core";
import { api } from "@neoread/api";
import { Progress } from "@neoread/ui/components/progress";
import { Button } from "@neoread/ui/components/button";
import { toast } from "sonner";

const activePollMs = 1200;
const idlePollMs = 10_000;

function isActive(job: Processing) {
  return (
    job.status === "queued" ||
    job.status === "running" ||
    job.bookLayout?.status === "queued" ||
    job.bookLayout?.status === "running"
  );
}

/** Polls processing while visible; `onPoll` runs after each successful read. */
export function useProcessing(onPoll?: () => void) {
  const [jobs, setJobs] = useState<Processing[]>([]);
  const [error, setError] = useState("");
  const snapshot = useRef("[]");
  const lastError = useRef("");
  const pollListener = useRef(onPoll);
  pollListener.current = onPoll;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    let interval = idlePollMs;
    const reportError = (message: string) => {
      if (message === lastError.current) return;
      lastError.current = message;
      setError(message);
    };
    const poll = async (signal: AbortSignal) => {
      try {
        const next = await api.processing(signal);
        if (signal.aborted) return;
        // The server returns ordered JSON records, including independent book layout progress.
        const encoded = JSON.stringify(next);
        if (encoded !== snapshot.current) {
          snapshot.current = encoded;
          setJobs(next);
        }
        interval = next.some(isActive) ? activePollMs : idlePollMs;
        reportError("");
        pollListener.current?.();
      } catch (e) {
        if (signal.aborted) return;
        reportError((e as Error).message);
      }
      timer = setTimeout(() => void poll(signal), interval);
    };
    const stop = () => {
      controller?.abort();
      controller = undefined;
      clearTimeout(timer);
    };
    const syncVisibility = () => {
      if (document.visibilityState === "hidden") stop();
      else if (!controller) {
        controller = new AbortController();
        void poll(controller.signal);
      }
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      stop();
    };
  }, []);
  return { jobs, error };
}
type LearningName = "处理" | "学习" | "解析";
/** The learning stage's wording for the name each library gives it. */
const learningText = (name: LearningName) =>
  ({
    处理: {
      running: t("处理中"),
      done: t("处理完成"),
      partial: t("已处理部分"),
      queued: t("等待处理"),
      waiting: t("处理待配置"),
      failed: t("处理失败"),
      retry: t("重试处理"),
    },
    学习: {
      running: t("学习中"),
      done: t("学习完成"),
      partial: t("已学习部分"),
      queued: t("等待学习"),
      waiting: t("学习待配置"),
      failed: t("学习失败"),
      retry: t("重试学习"),
    },
    解析: {
      running: t("解析中"),
      done: t("解析完成"),
      partial: t("已解析部分"),
      queued: t("等待解析"),
      waiting: t("解析待配置"),
      failed: t("解析失败"),
      retry: t("重试解析"),
    },
  })[name];
export function processingStages(
  job: Processing,
  learningName: LearningName = "处理",
) {
  const words = learningText(learningName);
  const learned = job.phase !== "learning";
  const translated = job.translating
    ? job.translating.status === "complete"
    : job.phase === "ready";
  return [
    {
      key: "learning",
      label: learned
        ? job.incomplete
          ? words.partial
          : words.done
        : words.running,
      icon: ScanLine,
      done: learned,
      active: !learned && job.status === "running",
      value: learned
        ? 100
        : job.pagesTotal
          ? Math.min(100, (job.pagesDone / job.pagesTotal) * 100)
          : null,
      count: job.pagesTotal
        ? t("{{done}} / {{total}} 页", {
            done: job.pagesDone,
            total: job.pagesTotal,
          })
        : t("正在识别正文"),
    },
    {
      key: "translating",
      label: translated ? t("翻译完成") : t("翻译中"),
      icon: Languages,
      done: translated,
      active: job.translating
        ? job.translating.status === "running"
        : job.phase === "translating" && job.status === "running",
      value: translated
        ? 100
        : job.translationsTotal
          ? Math.min(100, (job.translationsDone / job.translationsTotal) * 100)
          : 0,
      count: learned
        ? t("{{done}} / {{total}} 段", {
            done: job.translationsDone,
            total: job.translationsTotal,
          })
        : t("等待处理完成"),
    },
    // Image conversions run in their own queue and report separately.
    ...(job.conversionsTotal
      ? [
          {
            key: "converting",
            label:
              job.converting?.status === "complete"
                ? t("识别完成")
                : job.converting?.status === "waiting"
                  ? t("等待识图功能就绪")
                  : t("识别中"),
            icon: ImageIcon,
            done: job.converting?.status === "complete",
            active: job.converting?.status === "running",
            value: Math.min(
              100,
              ((job.conversionsDone ?? 0) / (job.conversionsTotal ?? 1)) * 100,
            ),
            count: `${job.conversionsDone ?? 0} / ${job.conversionsTotal ?? 0}`,
          },
        ]
      : []),
  ];
}
// Learning advances to a compact translation row; hide it once translation finishes.
function coverPhase(job: Processing) {
  return job.phase === "learning"
    ? "learning"
    : job.phase === "ready"
      ? "ready"
      : "processing";
}
function stageLabel(
  key: string,
  label: string,
  status: Processing["status"],
  learningName: LearningName,
) {
  if (key === "translating") {
    if (status === "queued") return t("等待翻译");
    if (status === "waiting") return t("翻译待配置");
    if (status === "failed") return t("翻译中断");
    return label;
  }
  const words = learningText(learningName);
  if (status === "queued") return words.queued;
  if (status === "waiting") return words.waiting;
  if (status === "failed") return words.failed;
  return label;
}
/**
 * Re-recognition parses inside the translation run; until its new layout is
 * published nothing is being translated, so it reads as parsing.
 */
export function displayedProcessing(job: Processing): Processing {
  return job.reparsing
    ? {
        ...job,
        phase: "learning",
        status: job.translating?.status ?? job.status,
      }
    : job;
}
export function CoverProcessing({
  job: reported,
  onSettings,
  unavailable = false,
  learningName = "处理",
}: {
  job: Processing;
  onSettings: () => void;
  unavailable?: boolean;
  learningName?: LearningName;
}) {
  const job = displayedProcessing(reported);
  const nextPhase = coverPhase(job);
  const [phase, setPhase] = useState(nextPhase);
  const [retrying, setRetrying] = useState(false);
  const retryLock = useRef(false);
  useEffect(() => {
    retryLock.current = false;
    setRetrying(false);
  }, [job.updatedAt]);
  const leaving = phase !== nextPhase;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setPhase(nextPhase), 750);
    return () => clearTimeout(timer);
  }, [leaving, nextPhase]);
  if (job.status === "paused")
    return job.bookLayout ? <CoverBookLayout layout={job.bookLayout} /> : null;
  if (phase === "ready")
    return job.bookLayout ? (
      <CoverBookLayout layout={job.bookLayout} />
    ) : job.incomplete ? (
      <span className="cover-incomplete" title={job.warning || job.detail}>
        {t("正文不完整")}
      </span>
    ) : null;
  const stages = processingStages(job, learningName).filter((stage) => {
    if (phase === "learning") return stage.key === "learning";
    if (stage.key === "learning") return false;
    return !(stage.done && job.translationsTotal === 0);
  });
  const status = (key: string, done: boolean): Processing["status"] => {
    if (done) return "complete";
    if (key === "translating" && job.translating) return job.translating.status;
    return key === job.phase ? job.status : "queued";
  };
  const retry = async () => {
    if (retryLock.current) return;
    retryLock.current = true;
    setRetrying(true);
    try {
      await api.process(job.documentId);
    } catch (e) {
      retryLock.current = false;
      setRetrying(false);
      toast.error((e as Error).message);
    }
  };
  return (
    <div
      className="cover-processing"
      key={phase}
      data-compact={phase !== "learning"}
      data-leaving={leaving}
      title={
        unavailable
          ? t("暂时无法同步进度")
          : [
              translationDetail(job.detail),
              job.warning,
              translationDetail(job.translating?.detail),
              job.translating?.warning,
            ]
              .filter(Boolean)
              .join("\n")
      }
    >
      {stages.map((stage) => {
        const state = status(stage.key, stage.done);
        const label = stageLabel(stage.key, stage.label, state, learningName);
        const count =
          stage.key === "learning"
            ? stage.value === null
              ? ""
              : `${Math.floor(stage.value)}%`
            : stage.key === "converting"
              ? `${job.conversionsDone ?? 0}/${job.conversionsTotal ?? 0}`
              : `${job.translationsDone}/${job.translationsTotal}`;
        return (
          <div
            key={stage.key}
            className="processing-step"
            data-stage={stage.key}
            data-active={!unavailable && !leaving && stage.active}
            data-done={stage.done || undefined}
            title={
              stage.key === "translating"
                ? translationDetail(job.translating?.detail)
                : job.detail
            }
          >
            <div className="processing-step-heading" role="status">
              {stage.done && (
                <Check className="size-3 processing-complete-icon" />
              )}
              {phase !== "learning" && stage.active && !stage.done && (
                <span
                  className="processing-activity-dot"
                  data-active={!unavailable && !leaving}
                  aria-hidden="true"
                />
              )}
              {phase !== "learning" &&
              !leaving &&
              (state === "waiting" || state === "failed") ? (
                <Button
                  size="xs"
                  variant="ghost"
                  className="cover-processing-action"
                  aria-label={
                    state === "waiting" ? t("需要先设置 AI") : t("重试翻译")
                  }
                  disabled={state === "failed" && (retrying || unavailable)}
                  onClick={state === "waiting" ? onSettings : retry}
                >
                  {state === "failed" && <RefreshCw className="size-3" />}
                  <span className="processing-label">{label}</span>
                </Button>
              ) : (
                <span className="processing-label">{label}</span>
              )}
              <span className="processing-count">
                <span
                  className="processing-count-value"
                  key={`${unavailable}:${count}`}
                >
                  {unavailable ? t("离线") : count}
                </span>
              </span>
              {phase === "learning" && !leaving && state === "failed" && (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="cover-processing-action cover-processing-retry"
                  aria-label={learningText(learningName).retry}
                  disabled={retrying || unavailable}
                  onClick={retry}
                >
                  <RefreshCw className="size-3" />
                </Button>
              )}
            </div>
            {phase === "learning" && (
              <Progress
                aria-label={label}
                value={stage.value ?? (stage.active && !unavailable ? null : 0)}
                className="processing-progress"
              />
            )}
            {phase === "learning" && !leaving && state === "waiting" && (
              <Button
                size="xs"
                variant="ghost"
                className="cover-processing-action"
                onClick={onSettings}
              >
                {t("需要先设置 AI")}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
const bookLayoutLabels = () => ({
  queued: t("等待识别"),
  running: t("识别中"),
  failed: t("识别失败"),
  complete: t("识别完成"),
});
// Book PDFs parse their layout in the background; fade out once every page is parsed.
function CoverBookLayout({
  layout,
}: {
  layout: NonNullable<Processing["bookLayout"]>;
}) {
  const active = layout.status !== "complete";
  const [visible, setVisible] = useState(active);
  useEffect(() => {
    if (active) {
      setVisible(true);
      return;
    }
    const timer = setTimeout(() => setVisible(false), 750);
    return () => clearTimeout(timer);
  }, [active]);
  if (!visible) return null;
  const label = bookLayoutLabels()[layout.status];
  const value = layout.pagesTotal
    ? Math.min(100, (layout.pagesDone / layout.pagesTotal) * 100)
    : null;
  return (
    <div
      className="cover-processing"
      data-compact={false}
      data-leaving={!active}
      title={
        layout.status === "failed"
          ? t("打开图书或重启应用后会重新识别")
          : undefined
      }
    >
      <div
        className="processing-step"
        data-active={layout.status === "running"}
        data-done={!active || undefined}
      >
        <div className="processing-step-heading" role="status">
          {!active && <Check className="size-3 processing-complete-icon" />}
          <span className="processing-label">{label}</span>
          {layout.pagesTotal > 0 && (
            <span className="processing-count">
              <span className="processing-count-value" key={layout.pagesDone}>
                {t("{{done}} / {{total}} 页", {
                  done: layout.pagesDone,
                  total: layout.pagesTotal,
                })}
              </span>
            </span>
          )}
        </div>
        <Progress
          aria-label={label}
          value={value ?? (layout.status === "running" ? null : 0)}
          className="processing-progress"
        />
      </div>
    </div>
  );
}
