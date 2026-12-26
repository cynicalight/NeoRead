import { useEffect, useState } from "react";
import type { TranslationBlock } from "@neoread/core";
import { api } from "@neoread/api";
type Previews = ReadonlyMap<string, TranslationBlock["sentences"]>;
const empty: Previews = new Map();
const noTranslations: TranslationBlock[] = [];

/**
 * A new `layoutRevision` replaces the source, and block IDs may be reused for
 * other text, so its old translations are dropped before the new snapshot.
 */
export function useTranslations(
  documentId: string,
  hrefs?: string[],
  active = true,
  layoutRevision = "",
) {
  const [error, setError] = useState("");
  const scope = hrefs?.join("\0");
  const source = `${documentId}\0${layoutRevision}`;
  const [view, setView] = useState({
    source,
    scope,
    translations: noTranslations,
    previews: empty,
  });
  useEffect(() => {
    setView((current) => ({
      source,
      scope,
      previews: empty,
      translations:
        current.source === source && scope !== ""
          ? current.translations
          : noTranslations,
    }));
    setError("");
    if (!active || scope === "") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 500;
    const subscribe = async () => {
      let connected = true;
      const latest = new Map<string, number>();
      try {
        await api.translationStream(
          documentId,
          controller.signal,
          (event) => {
            if (!connected || controller.signal.aborted) return;
            retryDelay = 500;
            setError("");
            if (event.event === "window") {
              const rows = new Map(event.data.map((row) => [row.blockId, row]));
              setView((current) => {
                const next = new Map(current.previews);
                const missing = new Set(rows.keys());
                const translations = current.translations.map((old) => {
                  const row = rows.get(old.blockId);
                  if (!row) return old;
                  missing.delete(old.blockId);
                  if (old.sourceHash !== row.sourceHash) return old;
                  next.delete(old.blockId);
                  return row;
                });
                if (
                  current.translations.some(
                    (old) =>
                      rows.has(old.blockId) &&
                      rows.get(old.blockId)?.sourceHash !== old.sourceHash,
                  )
                )
                  return current;
                for (const row of rows.values())
                  if (missing.has(row.blockId)) translations.push(row);
                return { ...current, translations, previews: next };
              });
              return;
            }
            if (event.event === "snapshot") {
              latest.clear();
              setView({
                source,
                scope,
                translations: event.data,
                previews: empty,
              });
            } else {
              const { blockId, sourceHash, sequence } = event.data;
              if (sequence !== undefined) {
                if (sequence <= (latest.get(blockId) ?? 0)) return;
                latest.set(blockId, sequence);
              }
              setView((current) => {
                const { translations, previews } = current;
                const index = translations.findIndex(
                  (b) => b.blockId === blockId,
                );
                if (
                  index >= 0 &&
                  translations[index]?.sourceHash !== sourceHash
                )
                  return current;
                if (event.event === "preview") {
                  if (index < 0) return current;
                  const next = new Map(previews);
                  if (event.data.sentences.length)
                    next.set(blockId, event.data.sentences);
                  else next.delete(blockId);
                  return { ...current, previews: next };
                }
                const saved = translations.slice();
                saved[index < 0 ? saved.length : index] = event.data;
                // A caption's preview and its persisted table conversion are independent.
                if (event.data.conversionOnly || !previews.has(blockId))
                  return { ...current, translations: saved };
                const next = new Map(previews);
                next.delete(blockId);
                return { ...current, translations: saved, previews: next };
              });
            }
          },
          scope?.split("\0"),
        );
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      } finally {
        connected = false;
        if (!controller.signal.aborted) {
          setView((current) =>
            current.previews.size ? { ...current, previews: empty } : current,
          );
          timer = setTimeout(() => void subscribe(), retryDelay);
          retryDelay = Math.min(retryDelay * 2, 5000);
        }
      }
    };
    void subscribe();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [documentId, source, scope, active]);
  const current = view.source === source && scope !== "";
  return {
    translations: current ? view.translations : noTranslations,
    previews: current && active && view.scope === scope ? view.previews : empty,
    error,
  };
}
