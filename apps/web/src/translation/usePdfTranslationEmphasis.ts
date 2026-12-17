import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFBlock, ReaderAdapter, TranslationBlock } from "@neoread/core";
import { reportDiagnostic } from "../diagnostics";
import { diagnosticError } from "../../../../packages/neoread-core/src/diagnostics";
import {
  PdfEmphasisCache,
  type BlockEmphasis,
} from "./pdf-translation-emphasis";

const none = new Map<string, BlockEmphasis>();
type LoadedPage = Awaited<ReturnType<PdfEmphasisCache["page"]>>;

export function usePdfTranslationEmphasis(
  documentId: string,
  adapter: ReaderAdapter | undefined,
  enabled: boolean,
  activePage: number,
  blocks: PDFBlock[],
  translations: ReadonlyMap<string, TranslationBlock>,
): ReadonlyMap<string, BlockEmphasis> {
  const cache = useMemo(() => {
    const read = adapter?.getPdfTextRuns?.bind(adapter);
    return read ? new PdfEmphasisCache(read) : undefined;
  }, [adapter, documentId]);
  const blocksByPage = useMemo(() => {
    const pages = new Map<number, PDFBlock[]>();
    for (const block of blocks) {
      const page = pages.get(block.page);
      if (page) page.push(block);
      else pages.set(block.page, [block]);
    }
    return pages;
  }, [blocks]);
  const visible = useMemo(
    () =>
      [activePage, activePage - 1, activePage + 1].filter((page) =>
        blocksByPage.has(page),
      ),
    [activePage, blocksByPage],
  );
  const available = visible.some((page) =>
    blocksByPage
      .get(page)
      ?.some((block) => translations.get(block.id)?.status === "complete"),
  );
  const reportedFailure = useRef<PdfEmphasisCache>(undefined);
  const [loaded, setLoaded] = useState<{
    cache: PdfEmphasisCache;
    pages: Map<number, LoadedPage>;
  }>();
  useEffect(() => {
    if (!enabled || !available || !cache) return;
    let canceled = false;
    const pages = new Map<number, LoadedPage>();
    void (async () => {
      for (const page of visible) {
        if (canceled) return;
        try {
          const ready = await cache.page(page);
          if (canceled) return;
          pages.set(page, ready);
          setLoaded((previous) => {
            const retained =
              previous?.cache === cache
                ? [...previous.pages].filter(([number]) =>
                    visible.includes(number),
                  )
                : [];
            return { cache, pages: new Map([...retained, ...pages]) };
          });
        } catch (error) {
          if (!canceled && reportedFailure.current !== cache) {
            reportedFailure.current = cache;
            reportDiagnostic({
              level: "warn",
              event: "pdf.emphasis.font_read_failed",
              detail: diagnosticError(error).detail,
            });
          }
        }
      }
    })();
    return () => {
      canceled = true;
    };
  }, [available, cache, enabled, visible]);

  return useMemo(() => {
    if (!enabled || !cache || loaded?.cache !== cache) return none;
    const result = new Map<string, BlockEmphasis>();
    for (const page of visible) {
      const ready = loaded.pages.get(page);
      if (!ready) continue;
      for (const block of blocksByPage.get(page) ?? []) {
        const translation = translations.get(block.id);
        const emphasis = translation && ready.emphasize(block, translation);
        if (emphasis) result.set(block.id, emphasis);
      }
    }
    return result;
  }, [blocksByPage, cache, enabled, loaded, translations, visible]);
}
