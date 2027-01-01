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

  async function generate(current?: string) {
    if (busy || !remaining) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy("generating");
    setError("");
    try {
      // Start near the reading position, then wrap once to fill earlier gaps.
      const index = blocks.findIndex((b) => b.id === current);
      const after = new Set(blocks.slice(Math.max(index, 0)).map((b) => b.id));
      const start = batches.findIndex((batch) =>
        batch.some((p) => after.has(p.blockId)),
      );
      const queue =
        start > 0
          ? [...batches.slice(start), ...batches.slice(0, start)]
          : batches;
      for (const batch of queue) {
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
  const map = useReadingResult(
    documentId,
    lang,
    revision,
    available && !remaining && !busy,
    api.readingMap,
  );
  return {
    map: { ...map, branches: map.result ?? [] },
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

export function useReadingResult<T>(
  id: string,
  lang: "zh" | "en",
  revision: string | undefined,
  ready: boolean,
  fetchResult: (
    id: string,
    lang: "zh" | "en",
    signal: AbortSignal,
    generate: boolean,
  ) => Promise<T>,
) {
  const [result, setResult] = useState<T>();
  const [busy, setBusy] = useState<"loading" | "generating">();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  async function load(generate: boolean) {
    if (!ready || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(generate ? "generating" : "loading");
    setError("");
    try {
      const rows = await fetchResult(id, lang, controller.signal, generate);
      if (!controller.signal.aborted) setResult(rows);
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(undefined);
      }
    }
  }
  useEffect(() => {
    setResult(undefined);
    setBusy(undefined);
    setError("");
    if (ready) void load(false);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [id, lang, revision, ready, fetchResult]);
  return {
    result,
    busy,
    error,
    generate: () => load(true),
    stop: () => request.current?.abort(),
  };
}
