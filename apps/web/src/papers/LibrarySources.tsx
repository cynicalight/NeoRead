import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen } from "lucide-react";
import { api } from "@neoread/api";
import {
  locationLabel,
  type DocumentLocation,
  type Message,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { ChatCitationNavigation } from "../chat/citations";
import type { LiveReadSources } from "../chat/chat-session";
import { libraryChatOwner } from "../chat/library-chat-drafts";
import { openLibraryDocument, useReaderStore } from "../store";

type CitationTarget = {
  documentId?: string;
  location?: DocumentLocation;
  text?: string;
};

function useLibrarySourceNavigation(identity: string) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController>(undefined);
  useEffect(() => {
    setError("");
    setPending(false);
    return () => request.current?.abort();
  }, [identity]);

  const visit = async (
    validate: (signal: AbortSignal) => Promise<CitationTarget>,
  ) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);
    try {
      const verified = await validate(controller.signal);
      if (controller.signal.aborted) return;
      const doc = useReaderStore
        .getState()
        .documents.find(
          ({ id, library }) =>
            id === verified.documentId && library === "papers",
        );
      if (!doc) throw new Error("论文已移除，请刷新书库");
      if (verified.location?.type !== "pdf")
        throw new Error("该来源缺少原文页码，无法跳转");
      await openLibraryDocument(doc, {
        id: doc.id,
        reference: { location: verified.location, text: verified.text ?? "" },
      });
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message);
    } finally {
      if (request.current === controller && !controller.signal.aborted) {
        request.current = undefined;
        setPending(false);
      }
    }
  };
  return { visit, pending, error };
}

export function LibraryAnswer({
  message,
  sessionId,
  children,
}: {
  message: Message;
  sessionId: string;
  children: ReactNode;
}) {
  const { visit, pending, error } = useLibrarySourceNavigation(message.id);
  const refs = useMemo(
    () =>
      (message.references ?? []).flatMap((ref) => {
        const key = ref.sourceId ?? ref.blockId;
        if (!key || !ref.documentId) return [];
        const ids =
          ref.blockId && ref.blockId !== key ? [key, ref.blockId] : [key];
        return [{ ...ref, key, ids }];
      }),
    [message.references],
  );
  const sourceIds = useMemo(() => refs.flatMap(({ ids }) => ids), [refs]);
  if (!refs.length) return children;

  const navigate = (id: string) => {
    void visit(async (signal) => {
      const target = await api.validateLibraryEvidence(
        sessionId,
        message.id,
        id,
        signal,
      );
      if (!target.valid) throw new Error("论文来源已失效，请刷新书库");
      return {
        ...target,
        text: refs.find((ref) => ref.ids.includes(id))?.text,
      };
    });
  };
  const label = (ref: (typeof refs)[number]) =>
    `${ref.documentTitle ?? "论文"} · ${locationLabel(ref.location)}`;
  return (
    <ChatCitationNavigation.Provider
      value={{
        sourceIds,
        previews: Object.fromEntries(
          refs.flatMap((ref) =>
            ref.ids.map(
              (id) => [id, { text: ref.text, label: label(ref) }] as const,
            ),
          ),
        ),
        navigate,
      }}
    >
      {children}
      <div className="mt-3 flex flex-wrap gap-1" aria-label="论文来源">
        {refs.map((ref) => (
          <Button
            key={ref.key}
            variant="outline"
            size="xs"
            className="max-w-full"
            title={label(ref)}
            disabled={pending}
            onClick={() => navigate(ref.key)}
          >
            <BookOpen className="size-3 shrink-0" />
            <span className="truncate">
              [{ref.key}] {ref.documentTitle ?? "论文"}
            </span>
            <span className="shrink-0 text-muted-foreground">
              {locationLabel(ref.location)}
            </span>
          </Button>
        ))}
      </div>
      {error && (
        <p className="reference-error" role="alert">
          {error}
        </p>
      )}
    </ChatCitationNavigation.Provider>
  );
}

export function LiveLibraryAnswer({
  sources,
  sessionId,
  children,
}: {
  sources?: LiveReadSources;
  sessionId: string;
  children: ReactNode;
}) {
  const { visit, error } = useLibrarySourceNavigation(
    `${sessionId}:${sources?.runId ?? ""}:${sources?.attemptId ?? ""}`,
  );
  return (
    <ChatCitationNavigation.Provider
      value={
        sources?.keys.length
          ? {
              sourceIds: sources.keys,
              navigate: (id) => {
                void visit((signal) =>
                  api.liveReadSource(
                    libraryChatOwner,
                    sessionId,
                    sources.runId,
                    sources.attemptId,
                    id,
                    signal,
                  ),
                );
              },
            }
          : undefined
      }
    >
      {children}
      {error && (
        <p className="reference-error" role="alert">
          {error}
        </p>
      )}
    </ChatCitationNavigation.Provider>
  );
}
