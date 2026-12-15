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
import { currentLanguage, t } from "../i18n";
import { levelBatches, levelParagraphs, type Detail } from "./reading-levels";

export function useReadingLevels(
  documentId: string,
  revision: string | undefined,
  blocks: PDFBlock[],
  enabled: boolean,
  pane: RefObject<HTMLDivElement | null>,
) {
  const lang = currentLanguage();
  const scope = documentId + "|" + revision + "|" + lang;
  const [detail, setDetail] = useState<Detail>("full");
  const [saved, setSaved] = useState(new Map<string, ReadingLevel>());
  const [busy, setBusy] = useState<"loading" | "generating">();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const prepared = enabled && (detail !== "full" || busy === "generating");
  const paragraphs = useMemo(
    () => levelParagraphs(prepared ? blocks : []),
    [prepared, blocks],
  );
  const batches = useMemo(
    () => (prepared ? levelBatches(blocks, paragraphs, saved) : []),
    [prepared, blocks, paragraphs, saved],
  );
  const remaining = batches.reduce((total, b) => total + b.length, 0);
  // Keep the paragraph under the reading position fixed across a level change
  // or a batch finishing above it. The PDF engine and outer sections stay mounted.
  const pinned = useRef<{ node: HTMLElement; top: number } | null>(null);
  function pin() {
    const host = pane.current;
    if (!host || !host.scrollTop) return;
    const y = host.getBoundingClientRect().top + host.clientHeight / 2;
    const node = Array.from(
      host.querySelectorAll<HTMLElement>("[data-reflow-block]"),
    ).find((n) => n.getBoundingClientRect().bottom > y);
    if (node) pinned.current = { node, top: node.getBoundingClientRect().top };
  }
  useLayoutEffect(() => {
    const anchor = pinned.current;
    if (anchor && pane.current?.contains(anchor.node)) {
      const host = pane.current;
      const rect = anchor.node.getBoundingClientRect();
      const target = Math.max(
        anchor.top,
        host.getBoundingClientRect().top +
          Math.min(24, host.clientHeight / 2) -
          rect.height,
      );
      host.scrollTop += rect.top - target;
    }
    pinned.current = null;
  }, [detail, saved]);
  useEffect(() => {
    setSaved(new Map());
    setError("");
    setBusy(undefined);
    return () => request.current?.abort();
  }, [scope]);
  const available = enabled && blocks.length > 0;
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

  function change(next: Detail) {
    if (next === detail) return;
    pin();
    setDetail(next);
  }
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
    change,
    paragraphs,
    saved,
    remaining,
    busy,
    error,
    generate,
    stop: () => request.current?.abort(),
  };
}
