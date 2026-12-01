import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { api } from "@neoread/api";
import type {
  Document,
  DocumentLocation,
  Message,
  SourceReference,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import { ChatCitationNavigation } from "../chat/citations";
import type { LiveReadSources } from "../chat/chat-session";
import { openLibraryReference, useReaderStore } from "../store";

function locationLabel(location: DocumentLocation) {
  if (location.type === "pdf") return `第 ${location.page} 页`;
  if (location.order) return `第 ${location.order.chapter + 1} 章`;
  return `章节 · ${location.href.split("#")[0].split("/").pop() || "原文"}`;
}

type Citation = {
  key: string;
  document?: Document;
  reference?: SourceReference;
};

function LibraryCitations<T extends Citation>({
  version,
  citations,
  resolve,
  children,
}: {
  version: string;
  citations: T[];
  resolve: (
    citation: T,
    document: Document,
    signal: AbortSignal,
  ) => Promise<SourceReference>;
  children?: ReactNode;
}) {
  const [error, setError] = useState("");
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    setError("");
    return () => request.current?.abort();
  }, [version]);
  const ids = useMemo(
    () => citations.map((citation) => citation.key),
    [citations],
  );
  const previews = useMemo(
    () =>
      Object.fromEntries(
        citations.map(({ key, document, reference }) => [
          key,
          {
            text: reference?.text ?? "",
            label: [
              document?.title ?? "论文已不可用",
              reference && locationLabel(reference.location),
            ]
              .filter(Boolean)
              .join(" · "),
          },
        ]),
      ),
    [citations],
  );
  const navigate = async (key: string) => {
    request.current?.abort();
    const citation = citations.find((item) => item.key === key);
    const document = citation?.document;
    if (!document || !citation) {
      setError("引用的论文已不可用");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setError("");
    try {
      await openLibraryReference(
        document,
        () => resolve(citation, document, controller.signal),
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message);
    }
  };
  return (
    <ChatCitationNavigation.Provider
      value={{ sourceIds: ids, previews, navigate }}
    >
      {children}
      {citations.some((citation) => citation.reference) && (
        <ul aria-label="引用论文" className="mt-2 grid gap-1">
          {citations.map(
            ({ key, document, reference }) =>
              reference && (
                <li key={key} className="min-w-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="max-w-full justify-start gap-2"
                    onClick={() => void navigate(key)}
                    title={previews[key].label}
                  >
                    <span className="truncate">
                      {document?.title ?? "论文已不可用"}
                    </span>
                    <Badge variant="secondary" className="max-w-32 shrink-0">
                      <span className="truncate">
                        {locationLabel(reference.location)}
                      </span>
                    </Badge>
                    <ArrowUpRight
                      aria-hidden="true"
                      className="size-3 shrink-0"
                    />
                  </Button>
                </li>
              ),
          )}
        </ul>
      )}
      {error && (
        <p role="alert" className="reference-error">
          {error}
        </p>
      )}
    </ChatCitationNavigation.Provider>
  );
}

export function LibrarySources({
  message,
  children,
}: {
  message: Message;
  children?: ReactNode;
}) {
  const documents = useReaderStore((state) => state.documents);
  const citations = useMemo(
    () =>
      (message.references ?? []).flatMap((reference) => {
        const key = reference.sourceId || reference.blockId;
        return key && reference.documentId && reference.location
          ? [
              {
                key,
                reference,
                document: documents.find(
                  (doc) => doc.id === reference.documentId && !doc.deletedAt,
                ),
              },
            ]
          : [];
      }),
    [message.references, documents],
  );
  return (
    <LibraryCitations
      version={message.id}
      citations={citations}
      resolve={async ({ key, reference }, doc, signal) => {
        const result = await api.validateEvidence(
          doc.id,
          message.id,
          key,
          signal,
        );
        if (!result.valid) throw new Error("原文引用位置已失效");
        return reference;
      }}
    >
      {children}
    </LibraryCitations>
  );
}

export function LiveLibrarySources({
  sessionId,
  sources,
  children,
}: {
  sessionId?: string;
  sources?: LiveReadSources;
  children: ReactNode;
}) {
  const documents = useReaderStore((state) => state.documents);
  const citations = useMemo(
    () =>
      (sources?.keys ?? []).map((key) => {
        // The wire key is <documentId>-<revision prefix>-<passage ordinal>.
        const documentId = /^(.+)-[^-]+-[1-9]\d*$/.exec(key)?.[1];
        return {
          key,
          document: documents.find(
            (doc) => doc.id === documentId && !doc.deletedAt,
          ),
        };
      }),
    [sources?.keys, documents],
  );
  return (
    <LibraryCitations
      version={JSON.stringify([sessionId, sources?.runId, sources?.attemptId])}
      citations={citations}
      resolve={({ key }, document, signal) => {
        if (!sessionId || !sources) throw new Error("本轮原文引用已失效");
        return api.liveReadSource(
          document.id,
          sessionId,
          sources.runId,
          sources.attemptId,
          key,
          signal,
        );
      }}
    >
      {children}
    </LibraryCitations>
  );
}
