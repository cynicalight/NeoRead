import { useEffect, useRef, useState } from "react";
import { Languages, Pause, RotateCcw } from "lucide-react";
import type { Processing } from "@neoread/core";
import { api, type ChapterTranslationStatus } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { toast } from "sonner";
import { chapterPhase } from "./chapterTranslation";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@neoread/ui/components/alert-dialog";
import { t } from "../i18n";

/**
 * Book translation controls bound to the reader's current chapter: translate,
 * pause, continue, or a completion check naming the chapter.
 */
export function BookChapterControls({
  documentId,
  processing,
  status,
  activeChapter,
  stale = false,
  onRequest,
  onChange,
}: {
  documentId: string;
  processing?: Processing;
  /** Counts of the current chapter; undefined while it is resolved. */
  status?: ChapterTranslationStatus;
  activeChapter?: Processing["chapter"];
  /** The counts belong to an earlier anchor and are being refetched. */
  stale?: boolean;
  /** Queues unfinished paragraphs, or explicitly retranslates the chapter. */
  onRequest: (retranslate?: boolean) => Promise<void>;
  /** Called after an action so the chapter counts are refetched. */
  onChange: () => void;
}) {
  const [saved, setSaved] = useState<Processing>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const serial = useRef(0);
  useEffect(() => {
    setSaved(undefined);
    setBusy(false);
    setConfirming(false);
    return () => {
      serial.current++;
    };
  }, [documentId]);
  const job =
    saved &&
    (!processing ||
      Date.parse(saved.updatedAt) > Date.parse(processing.updatedAt))
      ? saved
      : processing;
  const phase = status
    ? chapterPhase(status, job?.enabled === true)
    : undefined;
  useEffect(() => setConfirming(false), [status?.key]);
  const act = async (run: () => Promise<unknown>) => {
    const operation = ++serial.current;
    setBusy(true);
    try {
      await run();
      const next = await api.assistance(documentId);
      if (operation === serial.current) setSaved(next);
    } catch (e) {
      if (operation === serial.current) toast.error((e as Error).message);
    } finally {
      if (operation === serial.current) setBusy(false);
      onChange();
    }
  };
  const paragraphTask =
    !!job?.translationBlocks?.length && job.translationScopeKind !== "chapter";
  const action = paragraphTask && phase ? "untranslated" : phase;
  const working = action === "translating";
  const documentWork =
    job?.enabled &&
    (job.translationScopeKind === "chapter" || !!job.automaticConversionBlock);
  const pause = (documentWork || working) && (
    <Button
      variant="ghost"
      size="sm"
      disabled={busy || (!documentWork && stale)}
      onClick={() => void act(() => api.setAssistance(documentId, "pause"))}
    >
      <Pause />
      {t("暂停翻译")}
      {documentWork &&
        activeChapter &&
        !working &&
        t("第 {{pages}} 页", {
          pages:
            activeChapter.fromPage === activeChapter.toPage
              ? String(activeChapter.fromPage)
              : `${activeChapter.fromPage}–${activeChapter.toPage}`,
        })}
    </Button>
  );
  if (phase === "complete") {
    return (
      <div className="assistance-controls">
        {pause}
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy || stale}
                title={t("重新翻译本章")}
                aria-label={t("重新翻译本章")}
              />
            }
          >
            <RotateCcw aria-hidden="true" />
          </AlertDialogTrigger>
          <AlertDialogContent showCloseButton={!busy}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("重新翻译本章？")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("会用当前模型重新翻译本章，完成前旧译文照常显示。")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter variant="action">
              <Button
                disabled={busy || stale}
                onClick={() =>
                  void act(async () => {
                    await onRequest(true);
                    setConfirming(false);
                  })
                }
              >
                {busy ? t("正在开始…") : t("开始重新翻译")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }
  return (
    <div className="assistance-controls">
      {pause}
      {!working && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || stale || !phase}
          title={t("翻译本章未译内容")}
          onClick={() => void act(onRequest)}
        >
          <Languages />
          {action === "paused" ? t("继续翻译") : t("翻译本章")}
        </Button>
      )}
    </div>
  );
}
