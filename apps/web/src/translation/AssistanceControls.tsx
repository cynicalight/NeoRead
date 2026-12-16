import { useEffect, useRef, useState } from "react";
import {
  FileSearch,
  Pause,
  RotateCcw,
  Languages,
  Settings,
} from "lucide-react";
import type { Document, Processing } from "@neoread/core";
import { api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@neoread/ui/components/alert-dialog";
import { toast } from "sonner";
import { trackReparsePublication } from "../reparse-document";
import { requestAgentWaitAction, waitsForAgent } from "../agent-wait-request";
import { t } from "../i18n";

type Action = "start" | "pause" | "resume";

/**
 * Papers translate the whole document with start, pause and resume. Books use
 * BookChapterControls, bound to the current chapter.
 */
export function AssistanceControls({
  document: doc,
  processing,
  showTranslation = true,
}: {
  document: Document;
  processing?: Processing;
  showTranslation?: boolean;
}) {
  const documentId = doc.id;
  const [saved, setSaved] = useState<Processing>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const serial = useRef(0);
  const job =
    saved &&
    (!processing ||
      Date.parse(saved.updatedAt) > Date.parse(processing.updatedAt))
      ? saved
      : processing;
  useEffect(() => {
    let alive = true;
    setSaved(undefined);
    setBusy(false);
    setConfirming(false);
    void api
      .assistance(documentId)
      .then((p) => {
        if (alive) setSaved(p);
      })
      .catch(() => {});
    return () => {
      alive = false;
      serial.current++;
    };
  }, [documentId]);
  const complete = job?.status === "complete";
  const paperParsing =
    job?.phase === "learning" && !job.retranslating && !complete;
  if (!showTranslation && !paperParsing) return null;
  const parsingPending = paperParsing && job.status !== "failed";
  const [action, label]: [Action, string] =
    job?.enabled && (job.status === "failed" || job.status === "paused")
      ? ["resume", job.status === "failed" ? t("重试翻译") : t("继续翻译")]
      : job?.enabled && !complete
        ? ["pause", t("暂停翻译")]
        : !job?.enabled
          ? job?.startedAt && !job.manualTranslation
            ? ["resume", t("继续翻译")]
            : ["start", t("翻译", { context: "action" })]
          : ["start", t("翻译完成")];
  const finished = complete;
  // Pausing a job that only waits on the agent hides why nothing translates.
  const needsAgent =
    !paperParsing && !!job?.enabled && action === "pause" && waitsForAgent(job);
  const actionLabel = needsAgent
    ? t("需要先设置 AI")
    : paperParsing
      ? job.status === "failed"
        ? t("重试识别")
        : job.status === "running"
          ? t("识别中")
          : t("等待识别")
      : job?.reparsing
        ? action === "pause"
          ? t("暂停识别")
          : t("继续识别")
        : job?.retranslating
          ? action === "pause"
            ? t("暂停重译")
            : t("继续重译")
          : label;
  const run = () => api.setAssistance(documentId, action);
  return (
    <div className="assistance-controls">
      {!finished && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={actionLabel}
          disabled={busy || !job || parsingPending}
          title={job?.enabled ? job.detail : t("翻译全文和公式")}
          onClick={async () => {
            if (needsAgent) return requestAgentWaitAction();
            const operation = ++serial.current;
            setBusy(true);
            try {
              const next = await run();
              if (next && operation === serial.current) setSaved(next);
            } catch (e) {
              if (operation === serial.current)
                toast.error((e as Error).message);
            } finally {
              if (operation === serial.current) setBusy(false);
            }
          }}
        >
          {needsAgent ? (
            <Settings />
          ) : paperParsing ? (
            <FileSearch />
          ) : action === "pause" ? (
            <Pause />
          ) : action === "resume" && job?.status === "failed" ? (
            <RotateCcw aria-hidden="true" />
          ) : (
            <Languages />
          )}
          {actionLabel}
        </Button>
      )}
      {finished && (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                title={t("重新识别并翻译")}
                aria-label={t("重新识别并翻译")}
              />
            }
          >
            <RotateCcw aria-hidden="true" />
          </AlertDialogTrigger>
          <AlertDialogContent showCloseButton={!busy}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("重新识别并翻译全文？")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(
                  "会重新识别全文并全部重译。完成前旧译文照常显示，不受自动翻译页数限制。",
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter variant="action">
              <Button
                disabled={busy}
                onClick={async () => {
                  const operation = ++serial.current;
                  setBusy(true);
                  try {
                    const next = await api.setAssistance(
                      documentId,
                      "retranslate",
                    );
                    if (operation === serial.current) {
                      trackReparsePublication(doc, next);
                      setConfirming(false);
                      setSaved(next);
                      toast.success(t("已开始重新识别并翻译全文"));
                    }
                  } catch (e) {
                    if (operation === serial.current)
                      toast.error((e as Error).message);
                  } finally {
                    if (operation === serial.current) setBusy(false);
                  }
                }}
              >
                {busy ? t("正在开始…") : t("开始重新识别并翻译")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
