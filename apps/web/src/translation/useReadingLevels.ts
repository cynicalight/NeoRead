import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { api, type ReadingLevel } from "@neoread/api";
import { toast } from "sonner";
import type { PDFBlock } from "@neoread/core";
import { t } from "../i18n";
import { prepareLevelChange } from "./level-motion";
import {
  levelBatches,
  levelParagraphs,
  paperExtras,
  type Detail,
} from "./reading-levels";

export function useReadingLevels(
  documentId: string,
  revision: string | undefined,
  blocks: PDFBlock[],
  lang: "zh" | "en",
  pane: RefObject<HTMLDivElement | null>,
) {
  const scope = documentId + "|" + revision + "|" + lang;
  const [detail, setDetail] = useState<Detail>("key");
  const [saved, setSaved] = useState(new Map<string, ReadingLevel>());
  const [busy, setBusy] = useState<"loading" | "generating">();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const extras = useMemo(() => paperExtras(blocks), [blocks]);
  const paragraphs = useMemo(
    () => levelParagraphs(blocks, extras),
    [blocks, extras],
  );
  const batches = useMemo(
    () => levelBatches(blocks, paragraphs, saved),
    [blocks, paragraphs, saved],
  );
  const remaining = batches.reduce((total, b) => total + b.length, 0);
  const restore = useRef<(() => void) | undefined>(undefined);
  function pin() {
    if (pane.current)
      restore.current = prepareLevelChange(pane.current, undefined, false);
  }
  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  }, [saved]);
  useEffect(() => {
    setSaved(new Map());
    setError("");
    setBusy(undefined);
    return () => request.current?.abort();
  }, [scope]);
  const available = paragraphs.size > 0;
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy("loading");
    void api
      .readingLevels(documentId, lang, controller.signal)
      .then((rows) => {
        if (controller.signal.aborted) return;
        if (rows.length) {
          pin();
          setSaved(new Map(rows.map((row) => [row.blockId, row])));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(t("读取分层结果失败，仍可使用本地摘录"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(undefined);
      });
    return () => {
      request.current?.abort();
    };
  }, [scope, available]);

  async function generate() {
    if (busy || !remaining) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy("generating");
    setError("");
    try {
      for (const batch of batches) {
        const rows = await api.readingLevels(
          documentId,
          lang,
          controller.signal,
          batch,
        );
        if (controller.signal.aborted) return;
        pin();
        setSaved((previous) => {
          const next = new Map(previous);
          for (const row of rows) next.set(row.blockId, row);
          return next;
        });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError((err as Error).message);
        toast.error((err as Error).message);
      }
    } finally {
      if (request.current === controller) setBusy(undefined);
    }
  }
  return {
    detail,
    change: setDetail,
    extras,
    paragraphs,
    saved,
    remaining,
    busy,
    error,
    generate,
    stop: () => request.current?.abort(),
  };
}
