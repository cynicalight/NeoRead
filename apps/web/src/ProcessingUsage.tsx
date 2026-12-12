import { locale, t } from "./i18n";
import { useEffect, useState } from "react";
import type {
  Document,
  Processing,
  ProcessingUsage,
  TokenCounts,
} from "@neoread/core";
import { api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@neoread/ui/components/dialog";

export const usageStageLabels = (): Record<string, string> => ({
  chat: t("聊天"),
  overview: t("概要生成"),
  settling: t("图片识别"),
  translating: t("正文翻译"),
});
const providers = (): Record<string, string> => ({
  codex: "Codex",
  claude: "Claude Code",
  kimi: "Kimi Code",
  gemini: "Gemini",
  api: "API",
  "text-api": t("文字 API"),
  "image-api": t("图片 API"),
});
const count = (value: number) => value.toLocaleString(locale());
export function usageDuration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60
    ? t("{{seconds}} 秒", { seconds })
    : t("{{minutes}} 分 {{seconds}} 秒", {
        minutes: Math.floor(seconds / 60),
        seconds: seconds % 60,
      });
}
function sumOptional(a: number | null, b: number | null) {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}
function detail(value: number | null) {
  return value === null ? t("未返回") : count(value);
}
function add(a: TokenCounts, b: TokenCounts): TokenCounts {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    cachedInputTokens: sumOptional(a.cachedInputTokens, b.cachedInputTokens),
    cacheWriteInputTokens: sumOptional(
      a.cacheWriteInputTokens,
      b.cacheWriteInputTokens,
    ),
    reasoningOutputTokens: sumOptional(
      a.reasoningOutputTokens,
      b.reasoningOutputTokens,
    ),
  };
}
const zero: TokenCounts = {
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  cachedInputTokens: null,
  cacheWriteInputTokens: null,
  reasoningOutputTokens: null,
};
export function combineUsageReports(
  processing: ProcessingUsage,
  chat: ProcessingUsage,
): ProcessingUsage {
  return {
    historyComplete: processing.historyComplete && chat.historyComplete,
    total: add(processing.total, chat.total),
    calls: [...processing.calls, ...chat.calls],
    groups: [...processing.groups, ...chat.groups],
    stages: [...processing.stages, ...chat.stages],
    unknownCalls: processing.unknownCalls + chat.unknownCalls,
    failedCalls: processing.failedCalls + chat.failedCalls,
    partialCalls: processing.partialCalls + chat.partialCalls,
    elapsedMs:
      processing.stages.reduce((sum, stage) => sum + stage.durationMs, 0) +
      chat.elapsedMs,
  };
}
export function UsageDetails({ report }: { report: ProcessingUsage }) {
  const known = report.calls.some((call) =>
    call.models.some((model) => model.tokens !== null),
  );
  return (
    <div className="processing-usage">
      <dl className="usage-totals">
        <div>
          <dt>{t("已记录总量")}</dt>
          <dd>
            {known
              ? `${count(report.total.totalTokens)} tokens`
              : report.calls.length
                ? t("用量未知")
                : t("暂无记录")}
          </dd>
        </div>
        <div>
          <dt>{t("输入")}</dt>
          <dd>{known ? count(report.total.inputTokens) : "—"}</dd>
        </div>
        <div>
          <dt>{t("输出")}</dt>
          <dd>{known ? count(report.total.outputTokens) : "—"}</dd>
        </div>
        <div>
          <dt>{t("累计耗时")}</dt>
          <dd>
            {report.elapsedMs ? usageDuration(report.elapsedMs) : t("未记录")}
          </dd>
        </div>
      </dl>
      {!report.historyComplete && (
        <p className="usage-note">{t("仅统计近期开启记录后的用量。")}</p>
      )}
      {!!report.unknownCalls && (
        <p className="usage-note">
          {t("{{count}} 次调用未返回用量，总量可能不完整。", {
            count: report.unknownCalls,
          })}
        </p>
      )}
      {!!report.partialCalls && (
        <p className="usage-note">
          {t(
            "{{count}} 次未完成调用返回了部分用量，已计入；实际消耗可能更高。",
            {
              count: report.partialCalls,
            },
          )}
        </p>
      )}
      <div className="usage-table-scroll">
        <table className="usage-table">
          <caption className="sr-only">
            {t("各阶段与模型的 token 用量")}
          </caption>
          <thead>
            <tr>
              <th>{t("阶段")}</th>
              <th>{t("输入")}</th>
              <th>{t("输出")}</th>
              <th>{t("总量")}</th>
            </tr>
          </thead>
          <tbody>
            {["settling", "translating", "overview", "chat"]
              // Image consolidation was removed; keep its row only for past usage.
              .filter(
                (stage) =>
                  stage !== "settling" ||
                  report.calls.some((call) => call.stage === "settling"),
              )
              .map((stage) => {
                const groups = report.groups.filter(
                  (group) => group.stage === stage,
                );
                const tokens = groups.reduce(
                  (sum, group) => add(sum, group.tokens),
                  zero,
                );
                const known = report.calls.some(
                  (call) =>
                    call.stage === stage &&
                    call.models.some((model) => model.tokens !== null),
                );
                return (
                  <StageRows
                    key={stage}
                    stage={stage}
                    duration={
                      report.stages.find((item) => item.stage === stage)
                        ?.durationMs ?? 0
                    }
                    tokens={tokens}
                    groups={groups}
                    known={known}
                    calls={report.calls.filter((call) => call.stage === stage)}
                  />
                );
              })}
          </tbody>
        </table>
      </div>
      <p className="usage-note">
        {t("共请求 {{calls}} 次（失败 {{failed}} 次），含重试。", {
          calls: report.calls.length,
          failed: report.failedCalls,
        })}
      </p>
      <p className="usage-note">
        {t("缓存与思考部分已包含在总量内，不重复计算。")}
      </p>
    </div>
  );
}
function StageRows({
  stage,
  duration,
  tokens,
  groups,
  known,
  calls,
}: {
  stage: string;
  duration: number;
  tokens: TokenCounts;
  groups: ProcessingUsage["groups"];
  known: boolean;
  calls: ProcessingUsage["calls"];
}) {
  return (
    <>
      <tr className="usage-stage">
        <td colSpan={4}>
          <details className="usage-models">
            <summary
              aria-label={t("{{stage}}模型调用详情", {
                stage: usageStageLabels()[stage],
              })}
            >
              <span className="usage-stage-name">
                {usageStageLabels()[stage]}
                <small>
                  {usageDuration(duration)} ·{" "}
                  {stage === "chat" &&
                    `${t("{{count}} 次提问", {
                      count: new Set(calls.map((call) => call.target)).size,
                    })} · `}
                  {t("{{count}} 次调用", { count: calls.length })}
                </small>
              </span>
              <span>{known ? count(tokens.inputTokens) : "—"}</span>
              <span>{known ? count(tokens.outputTokens) : "—"}</span>
              <span>
                {known
                  ? count(tokens.totalTokens)
                  : calls.length
                    ? t("未知")
                    : t("未记录")}
              </span>
            </summary>
            {groups.length === 0 ? (
              <p className="usage-note">{t("暂无模型调用记录。")}</p>
            ) : (
              groups.map((group) => {
                const linked = calls.filter(
                  (call) =>
                    call.provider === group.provider &&
                    call.models.some((model) => model.model === group.model),
                );
                const complete = linked.filter(
                  (call) => call.status === "complete",
                ).length;
                const running = linked.filter(
                  (call) => call.status === "running",
                ).length;
                const failed = linked.length - complete - running;
                const finished = linked.filter((call) => !!call.finishedAt);
                const duration = finished.reduce(
                  (sum, call) =>
                    sum +
                    Math.max(
                      0,
                      new Date(call.finishedAt!).getTime() -
                        new Date(call.startedAt).getTime(),
                    ),
                  0,
                );
                const partial = linked.filter(
                  (call) =>
                    call.status !== "complete" &&
                    call.models.some(
                      (model) =>
                        model.model === group.model && model.tokens !== null,
                    ),
                ).length;
                const known = group.calls > group.unknownCalls;
                return (
                  <section
                    className="usage-model"
                    key={`${group.provider}:${group.model}`}
                    aria-label={t("{{model}} 调用统计", {
                      model: group.model || t("未知模型"),
                    })}
                  >
                    <div className="usage-model-heading">
                      <strong>{group.model || t("未知模型")}</strong>
                      <span>
                        {providers()[group.provider] || group.provider}
                      </span>
                    </div>
                    <dl className="usage-model-metrics">
                      <div>
                        <dt>{t("调用次数")}</dt>
                        <dd>{group.calls}</dd>
                      </div>
                      <div>
                        <dt>{t("成功")}</dt>
                        <dd>{complete}</dd>
                      </div>
                      <div>
                        <dt>{t("未成功")}</dt>
                        <dd>{failed}</dd>
                      </div>
                      <div>
                        <dt>{t("进行中")}</dt>
                        <dd>{running}</dd>
                      </div>
                      <div>
                        <dt>{t("输入 token")}</dt>
                        <dd>
                          {known ? count(group.tokens.inputTokens) : t("未知")}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("输出 token")}</dt>
                        <dd>
                          {known ? count(group.tokens.outputTokens) : t("未知")}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("总 token")}</dt>
                        <dd>
                          {known ? count(group.tokens.totalTokens) : t("未知")}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("关联调用累计耗时")}</dt>
                        <dd>
                          {finished.length
                            ? usageDuration(duration)
                            : t("未记录")}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("缓存读取 token")}</dt>
                        <dd>{detail(group.tokens.cachedInputTokens)}</dd>
                      </div>
                      <div>
                        <dt>{t("缓存写入 token")}</dt>
                        <dd>{detail(group.tokens.cacheWriteInputTokens)}</dd>
                      </div>
                      <div>
                        <dt>{t("推理 token")}</dt>
                        <dd>{detail(group.tokens.reasoningOutputTokens)}</dd>
                      </div>
                      <div>
                        <dt>{t("用量未知")}</dt>
                        <dd>
                          {t("{{count}} 次", { count: group.unknownCalls })}
                        </dd>
                      </div>
                    </dl>
                    {!!partial && (
                      <p className="usage-note">
                        {t("{{count}} 次调用的用量可能不完整。", {
                          count: partial,
                        })}
                      </p>
                    )}
                    {finished.length < linked.length && (
                      <p className="usage-note">
                        {t(
                          "{{count}} 次调用未记录结束时间，累计耗时可能不完整。",
                          {
                            count: linked.length - finished.length,
                          },
                        )}
                      </p>
                    )}
                  </section>
                );
              })
            )}
          </details>
        </td>
      </tr>
    </>
  );
}
export function ProcessingUsageDialog({
  document,
  job,
  onClose,
}: {
  document: Document | null;
  job?: Processing;
  onClose: () => void;
}) {
  const [report, setReport] = useState<ProcessingUsage | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const documentId = document?.id;
  useEffect(() => {
    setReport(null);
    setError("");
  }, [documentId]);
  useEffect(() => {
    if (!documentId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const [processing, chat] = await Promise.all([
          api.processingUsage(documentId),
          api.chatUsage(documentId),
        ]);
        const next = combineUsageReports(processing, chat);
        if (!stopped) {
          setReport(next);
          setError("");
        }
      } catch (e) {
        if (!stopped) setError((e as Error).message);
      }
      if (!stopped) timer = setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [documentId, job?.updatedAt, job?.status, retry]);
  return (
    <Dialog
      open={!!document}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="usage-dialog">
        <DialogHeader>
          <DialogTitle>{t("用量统计")}</DialogTitle>
          <DialogDescription>{document?.title}</DialogDescription>
        </DialogHeader>
        {error && (
          <div role="alert">
            <p>{error}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRetry((value) => value + 1)}
            >
              {t("重新加载")}
            </Button>
          </div>
        )}
        {report ? (
          <UsageDetails report={report} />
        ) : (
          !error && <p role="status">{t("正在读取统计…")}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
