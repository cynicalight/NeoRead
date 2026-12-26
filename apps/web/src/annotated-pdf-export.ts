import { t } from "./i18n";
import { readPDFOutline } from "./readers/pdf-outline";
import { buildNavigation } from "./navigation-model";
import type { Document, DocumentChatSession, Message } from "@neoread/core";
import { api, publicationURL } from "@neoread/api";
import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { annotatedPDF } from "./readers/pdf-export";
import { figureNotes } from "./readers/figure-notes";

export type ExportSession = Pick<DocumentChatSession, "id" | "title" | "createdAt"> & {
  legacyMessages?: Message[];
};

export async function documentExportSessions(
  documentId: string,
  signal: AbortSignal,
): Promise<ExportSession[]> {
  const sessions = await api.chatSessions(documentId, signal);
  if (sessions.length) return sessions;
  // Libraries predating sessions can still have answers linked to annotations.
  signal.throwIfAborted();
  const legacyMessages = (await api.messages(documentId, signal)).filter(
    (message) => message.documentId === documentId,
  );
  const first = legacyMessages[0];
  return first
    ? [{ id: "", title: t("Agent 对话"), createdAt: first.createdAt, legacyMessages }]
    : [];
}

export async function documentExportMessages(
  documentId: string,
  session: ExportSession,
  signal: AbortSignal,
) {
  if (session.legacyMessages) return session.legacyMessages;
  const history = await api.sessionMessages("", session.id, signal);
  // Association selects conversations, not their individual turns.
  return history.filter(
    (message) => message.documentId === documentId &&
      (!message.sessionId || message.sessionId === session.id),
  );
}

async function annotationAnswers(documentId: string, ids: Set<string>, signal: AbortSignal) {
  if (!ids.size) return {};
  const sessions = await documentExportSessions(documentId, signal);
  signal.throwIfAborted();
  const histories = await Promise.all(
    sessions.map((session) => documentExportMessages(documentId, session, signal)),
  );
  const answers: Record<string, string> = {};
  for (const history of histories)
    for (const message of history)
      if (message.role === "assistant" && ids.has(message.id))
        answers[message.id] = message.content;
  return answers;
}

/**
 * A copy of the PDF with NeoRead's navigation (edited outline and bookmarks)
 * written into it, plus its annotations when `marks` is set. Without either,
 * the original bytes are returned unchanged.
 */
export async function annotatedPDFBlob(
  doc: Document,
  signal: AbortSignal,
  includeMarks = true,
) {
  const [annotations, navigation] = await Promise.all([
    api.annotations(doc.id, signal),
    api.navigation(doc.id),
  ]);
  signal.throwIfAborted();
  const marks = includeMarks
    ? annotations.filter(
        (a) => a.kind !== "bookmark" && a.location.type === "pdf",
      )
    : [];
  const edited =
    Object.keys(navigation.entries).length > 0 ||
    annotations.some((a) => a.kind === "bookmark");
  if (!marks.length && !edited) {
    const response = await fetch(publicationURL(doc.id, "original.pdf"), {
      signal,
    });
    if (!response.ok) throw new Error(t("原文读取失败，请重试"));
    return response.blob();
  }
  const answerIds = new Set(marks.flatMap((mark) =>
    mark.kind === "question" && mark.answerId ? [mark.answerId] : [],
  ));
  const [answers, blocks] = await Promise.all([
    annotationAnswers(doc.id, answerIds, signal),
    api.blocks(doc.id, signal),
  ]);
  signal.throwIfAborted();

  // Loaded on demand so the library does not carry the PDF engine.
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc ||= workerURL;
  const result = await annotatedPDF(
    pdfjs.getDocument,
    {
      url: publicationURL(doc.id, "original.pdf"),
      cMapUrl: "/pdf-assets/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdf-assets/standard_fonts/",
      wasmUrl: "/pdf-assets/wasm/",
    },
    marks,
    {
      answers,
      figures: new Set([...figureNotes(marks, blocks).values()].flat()),
      // Keep the original bytes (including the outline) for annotation-only exports.
      navigation: !edited
        ? undefined
        : async (pdf) =>
            buildNavigation(
              await readPDFOutline(pdf),
              blocks,
              annotations,
              navigation,
            ).filter((item) => !item.id.startsWith("page-")),
    },
  );
  signal.throwIfAborted();
  return new Blob([result.bytes as Uint8Array<ArrayBuffer>], {
    type: "application/pdf",
  });
}
