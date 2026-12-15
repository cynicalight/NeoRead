import { useEffect, useState } from "react";
import { api } from "@neoread/api";
import type { Document, Processing } from "@neoread/core";
import { useReaderStore } from "../store";

// A document already written in the reader's first language needs no
// translation modes. Missing or mixed evidence keeps them available. The
// server caches its answer; the revision here only avoids refetching on every
// translation progress tick.
export function useDocumentLanguage(doc: Document, processing?: Processing) {
  return useDocumentLanguageState(doc, processing) === true;
}

/** Undefined until the server answers for the current revision. */
export function useDocumentLanguageState(
  doc: Document,
  processing?: Processing,
): boolean | undefined {
  const language = useReaderStore(
    (state) => state.theme.primaryLanguage ?? "zh",
  );
  // Parse stage flags move a few times per document; page counts tick on every
  // page and would refetch the sampled pages for no new evidence.
  const revision = `${doc.id}:${language}:${doc.metadata?.language ?? ""}:${processing?.phase ?? ""}:${processing?.status ?? ""}:${processing?.layoutRevision ?? ""}`;
  const [result, setResult] = useState<{ revision: string; same: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const value = await api.documentLanguage(
            doc.id,
            language,
            controller.signal,
          );
          if (!controller.signal.aborted)
            setResult({ revision, same: value.sameLanguage === true });
        } catch {
          if (!controller.signal.aborted) setResult({ revision, same: false });
        }
      })();
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [doc.id, language, revision]);
  return result?.revision === revision ? result.same : undefined;
}
