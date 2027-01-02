import { consumeAnnotationStream } from "./annotation-stream";
import {
  diagnosticFetch,
  reportDiagnostic,
  reportRequestFinish,
} from "./diagnostics";
import {
  uploadAttachment,
  type AttachmentUploadOptions,
} from "./attachment-upload";
import {
  diagnosticError,
  diagnosticRoute,
} from "../../neoread-core/src/diagnostics";
export { setDiagnosticReporter, reportDiagnostic } from "./diagnostics";
import { randomUUID } from "./random-uuid";
export { randomUUID };
import {
  consumeTranslationStream,
  type TranslationEvent,
} from "./translation-stream";
import {
  ChatStreamError,
  consumeChatStream,
  type ChatApprovalDecision,
  type ChatStreamEvent,
} from "./chat-stream";
export {
  ChatStreamError,
  type ChatApproval,
  type ChatApprovalDecision,
  type ChatStreamEvent,
} from "./chat-stream";
import { consumeCiteEvents, type CiteEvent } from "./cite-events";
export type { CiteEvent } from "./cite-events";
import createClient from "openapi-fetch";
import type { components, paths } from "./schema";
import type {
  ChatRun,
  ChatRunInstruction,
  DocumentChatSession,
  WorkbenchArtifact,
  WorkbenchArtifactDetail,
  WorkbenchAutomation,
  WorkbenchAutomationInput,
  WorkbenchAutomationRun,
  WorkbenchFolderPlan,
  Document,
  DocumentOverview,
  OverviewJob,
  TagBoard,
  DocumentLocation,
  LibraryResourceRef,
  Annotation,
  AnnotationCard,
  SearchResult,
  Provider,
  Message,
  ReaderTheme,
  SourceReference,
  Processing,
  ProcessingUsage,
  PDFBlock,
  AIConfig,
  AICapability,
  AgentModel,
  LibraryMode,
  LibraryPreferences,
  GuidePreferences,
  PaperMetadata,
  PaperMetadataField,
  ReadingStatus,
  JournalRankConfig,
  JournalRankResult,
} from "@neoread/core";
let sessionToken = "";
export type CustomPrompt = { id: string; description: string; prompt: string };
export type FootnoteTemplate = { name: string; pattern: string };
export type WorkbenchActivity = components["schemas"]["WorkbenchActivity"];
export type SkillSummary = components["schemas"]["SkillSummary"];
export type InstalledSkill = components["schemas"]["InstalledSkill"];
export type McpSettings = components["schemas"]["McpSettings"];
export type McpChange = components["schemas"]["McpChange"];
export type SkillDraft = components["schemas"]["SkillDraft"];
export type ChatWorkspace = components["schemas"]["ChatWorkspace"];
export type ChatSessionPatch = components["schemas"]["UpdateGlobalChatSession"];
export function configureAPI(token: string) {
  sessionToken = token;
}
/** PDF.js reuses these credentials for both the initial request and byte ranges. */
export function paperAttachmentSource(
  documentId: string,
  attachmentId: string,
) {
  return {
    url: `/api/documents/${encodeURIComponent(documentId)}/attachments/${encodeURIComponent(attachmentId)}/file`,
    httpHeaders: { Authorization: `Bearer ${sessionToken}` },
  };
}
export function publicationURL(documentId: string, resource: string) {
  return `/pub/${encodeURIComponent(sessionToken)}/${encodeURIComponent(documentId)}/${resource}`;
}
/** The book's own cover, or the stored first page of a PDF. */
export function coverURL(documentId: string, revision?: number) {
  return publicationURL(
    documentId,
    `neoread-cover${revision ? `?v=${revision}` : ""}`,
  );
}
export function blockImageURL(
  documentId: string,
  blockId: string,
  revision?: string,
) {
  return publicationURL(
    documentId,
    `assets/${encodeURIComponent(blockId)}.png${revision ? `?v=${encodeURIComponent(revision)}` : ""}`,
  );
}
export const client = createClient<paths>();
const requestStarted = new WeakMap<Request, number>();
client.use({
  onRequest({ request }) {
    request.headers.set("Authorization", `Bearer ${sessionToken}`);
    requestStarted.set(request, performance.now());
    return request;
  },
  onResponse({ request, response }) {
    const started = requestStarted.get(request);
    reportRequestFinish({
      level: response.ok ? "info" : "error",
      event: "api.finish",
      route: diagnosticRoute(new URL(request.url).pathname),
      method: request.method,
      status: response.status,
      requestId: response.headers.get("X-NeoRead-Request-ID") || undefined,
      durationMs:
        started === undefined
          ? undefined
          : Math.round(performance.now() - started),
    });
    return response;
  },
  onError({ request, error }) {
    reportDiagnostic({
      level: "error",
      event: "api.failed",
      route: diagnosticRoute(new URL(request.url).pathname),
      method: request.method,
    });
    return;
  },
});
/** A failed request; `code` and `pages` identify a long paper to confirm. */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly pages?: number,
    readonly status?: number,
  ) {
    super(message);
  }
}
/** A provider login rejection; the upstream response is kept separate from the user message. */
export class PiLoginError extends RequestError {
  constructor(
    message: string,
    readonly upstreamStatus?: number,
    readonly upstreamErrorBody?: string,
  ) {
    super(message);
  }
}
const workbenchArtifactsPath = "/api/workbench/artifacts";
const workbenchAutomationsPath = "/api/workbench/automations";
const artifactPath = (id: string) =>
  `${workbenchArtifactsPath}/${encodeURIComponent(id)}`;
const automationPath = (id: string) =>
  `${workbenchAutomationsPath}/${encodeURIComponent(id)}`;

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await diagnosticFetch(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      ...(init.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...init.headers,
    },
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new RequestError(
      data.error || `请求失败 (${response.status})`,
      data.code,
      data.pages,
      response.status,
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
// Fetch keepalive has a shared 64 KiB in-flight body budget. Leave headroom,
// and retain ordinary saving for large notes / concurrent requests.
let noteKeepaliveBytes = 0;
async function saveDocumentNote(id: string, body: string) {
  const payload = JSON.stringify({ body });
  const bytes = new TextEncoder().encode(payload).byteLength;
  const keepalive = noteKeepaliveBytes + bytes <= 60 * 1024;
  if (keepalive) noteKeepaliveBytes += bytes;
  try {
    return await request<{ body: string; updatedAt?: string }>(
      `/api/documents/${encodeURIComponent(id)}/note`,
      { method: "PUT", body: payload, keepalive },
    );
  } finally {
    if (keepalive) noteKeepaliveBytes -= bytes;
  }
}
// Keep annotation writes and undo in the same client order, including failures.
let annotationQueue = Promise.resolve();
let annotationSession = "";
function annotationRequest<T>(path: string, init: RequestInit): Promise<T> {
  annotationSession ||= randomUUID();
  const operation = annotationQueue.then(() =>
    request<T>(path, {
      ...init,
      headers: { ...init.headers, "X-NeoRead-Undo-Session": annotationSession },
    }),
  );
  annotationQueue = operation.then(
    () => {},
    () => {},
  );
  return operation;
}
export type ZoteroScan = components["schemas"]["ZoteroScan"];
export type ZoteroImportResult = components["schemas"]["ZoteroImportResult"];
export type PaperAttachment = components["schemas"]["PaperAttachment"];
export type PaperRefreshProgress =
  components["schemas"]["PaperRefreshProgress"];
export type ChapterTranslationStatus =
  paths["/api/documents/{id}/translations/chapter-status"]["post"]["responses"]["200"]["content"]["application/json"];
export type OCRStatus = components["schemas"]["OCRStatus"];
export type OCRAction = components["schemas"]["OCRAction"];
export type GPUStatus = components["schemas"]["GPUStatus"];
export type GPUAction = components["schemas"]["GPUAction"];

function fetchMarkdownExport(
  id: string,
  format: "markdown" | "zip",
  signal?: AbortSignal,
  selection?: {
    notesMarkdown: string;
    sources?: ("original" | "translation")[];
  },
  annotations = false,
): Promise<Blob> {
  return fetchExport(
    `/api/documents/${encodeURIComponent(id)}/translations/export?format=${format}${annotations ? "&annotations=1" : ""}`,
    signal,
    selection,
  );
}

/** Downloads an export; a body makes it a JSON POST. */
async function fetchExport(
  path: string,
  signal?: AbortSignal,
  body?: object,
): Promise<Blob> {
  const response = await diagnosticFetch(path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new RequestError(data.error || `导出失败 (${response.status})`);
  }
  return response.blob();
}

export type EPUBExportEntry = components["schemas"]["EPUBExportEntry"];

export function isNoteImagePath(path: string): boolean {
  return /^assets\/[0-9a-f]{64}\.(png|jpg|gif|webp)$/.test(path);
}

const chatSessionsPath = "/api/chat-sessions";

function chatSessionPath(sessionId: string): string {
  return `${chatSessionsPath}/${encodeURIComponent(sessionId)}`;
}

function chatRunPath(sessionId: string, runId: string): string {
  return `${chatSessionPath(sessionId)}/runs/${encodeURIComponent(runId)}`;
}

export const api = {
  uploadNoteImage: (id: string, file: Blob) =>
    request<{ path: string }>(
      `/api/documents/${encodeURIComponent(id)}/note-images`,
      {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      },
    ),
  saveEPUBImageRaster: (id: string, blockId: string, png: Blob) =>
    request<void>(
      `/api/documents/${encodeURIComponent(id)}/blocks/${encodeURIComponent(blockId)}/image`,
      {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: png,
      },
    ),
  noteImage: async (path: string, signal?: AbortSignal): Promise<Blob> => {
    if (!isNoteImagePath(path)) throw new Error("不是书库图片");
    const response = await diagnosticFetch(
      `/api/note-images/${path.slice("assets/".length)}`,
      {
        headers: { Authorization: `Bearer ${sessionToken}` },
        signal,
      },
    );
    if (!response.ok)
      throw new RequestError(
        `读取图片失败 (${response.status})`,
        undefined,
        undefined,
        response.status,
      );
    return response.blob();
  },
  paperRefreshStatus: () =>
    request<PaperRefreshProgress>("/api/diagnostics/paper-refresh"),
  startPaperRefresh: () =>
    request<PaperRefreshProgress>("/api/diagnostics/paper-refresh", {
      method: "POST",
    }),
  paperAttachments: (id: string) =>
    request<PaperAttachment[]>(
      `/api/documents/${encodeURIComponent(id)}/attachments`,
    ),
  addPaperAttachment: (
    id: string,
    file: File,
    options?: AttachmentUploadOptions,
  ) =>
    uploadAttachment<PaperAttachment>(
      `/api/documents/${encodeURIComponent(id)}/attachments`,
      sessionToken,
      file,
      options,
    ),
  addPaperLink: (id: string, title: string, url: string) =>
    request<PaperAttachment>(
      `/api/documents/${encodeURIComponent(id)}/attachments`,
      {
        method: "POST",
        body: JSON.stringify({ title, url }),
      },
    ),
  renamePaperAttachment: (id: string, attachment: string, title: string) =>
    request<PaperAttachment>(
      `/api/documents/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachment)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ title }),
      },
    ),
  removePaperAttachment: (id: string, attachment: string) =>
    request<void>(
      `/api/documents/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachment)}`,
      { method: "DELETE" },
    ),
  downloadPaperAttachment: async (
    id: string,
    attachment: string,
    signal?: AbortSignal,
  ): Promise<Blob> => {
    const source = paperAttachmentSource(id, attachment);
    const response = await diagnosticFetch(source.url, {
      headers: source.httpHeaders,
      signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new RequestError(data.error || `附件下载失败 (${response.status})`);
    }
    return response.blob();
  },
  navigation: (id: string) =>
    request<import("@neoread/core").DocumentNavigation>(
      `/api/documents/${encodeURIComponent(id)}/navigation`,
    ),
  saveNavigation: (
    id: string,
    navigation: import("@neoread/core").DocumentNavigation,
  ) =>
    request<import("@neoread/core").DocumentNavigation>(
      `/api/documents/${encodeURIComponent(id)}/navigation`,
      {
        method: "PUT",
        body: JSON.stringify(navigation),
      },
    ),
  journalRankConfig: () =>
    request<JournalRankConfig>("/api/journal-ranks/config"),
  saveJournalRankConfig: (config: {
    enabled: boolean;
    filterMode: JournalRankConfig["filterMode"];
    selected: string[];
    key?: string;
  }) =>
    request<JournalRankConfig>("/api/journal-ranks/config", {
      method: "PUT",
      body: JSON.stringify(config),
    }),
  documentJournalRank: (id: string, refresh = false) =>
    request<JournalRankResult>(
      `/api/documents/${encodeURIComponent(id)}/journal-rank${refresh ? "?refresh=1" : ""}`,
    ),
  connectorStatus: () =>
    request<
      paths["/api/connector/status"]["get"]["responses"][200]["content"]["application/json"]
    >("/api/connector/status"),
  connectorRevision: () =>
    request<{ revision: number }>("/api/connector/revision"),
  snapshotStatus: (id: string) =>
    request<{ available: boolean; sourceUrl?: string }>(
      `/api/documents/${encodeURIComponent(id)}/snapshot`,
    ),
  scanEndNote: (directory: string) =>
    request<ZoteroScan>("/api/import/endnote/scan", {
      method: "POST",
      body: JSON.stringify({ directory }),
    }),
  importEndNote: (
    scanId: string,
    entryId: string,
    options?: {
      library?: LibraryMode;
      allowLarge?: boolean;
      autoTranslate?: boolean;
    },
  ) =>
    request<ZoteroImportResult>("/api/import/endnote", {
      method: "POST",
      body: JSON.stringify({ scanId, entryId, ...options }),
    }),
  zoteroDefaults: () => request<{ directory: string }>("/api/import/zotero"),
  scanZotero: (directory: string, linkedBase = "") =>
    request<ZoteroScan>("/api/import/zotero/scan", {
      method: "POST",
      body: JSON.stringify({ directory, linkedBase }),
    }),
  importZotero: (
    scanId: string,
    entryId: string,
    options?: {
      library?: LibraryMode;
      allowLarge?: boolean;
      autoTranslate?: boolean;
    },
  ) =>
    request<ZoteroImportResult>("/api/import/zotero", {
      method: "POST",
      body: JSON.stringify({ scanId, entryId, ...options }),
    }),
  chatUsage: (id: string) =>
    request<ProcessingUsage>(
      `/api/documents/${encodeURIComponent(id)}/chat-usage`,
    ),
  processingUsage: (id: string) =>
    request<ProcessingUsage>(
      `/api/documents/${encodeURIComponent(id)}/processing-usage`,
    ),
  tagBoards: () => request<TagBoard[]>("/api/tag-boards"),
  createTagBoard: (board: Omit<TagBoard, "id">) =>
    request<TagBoard>("/api/tag-boards", {
      method: "POST",
      body: JSON.stringify(board),
    }),
  updateTagBoard: (id: string, board: Omit<TagBoard, "id">) =>
    request<TagBoard>(`/api/tag-boards/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(board),
    }),
  removeTagBoard: (id: string) =>
    request<void>(`/api/tag-boards/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  translateSelection: (
    selection: { text: string; context?: { before: string; after: string } },
    signal: AbortSignal,
  ) =>
    request<{ text: string }>("/api/translate-selection", {
      method: "POST",
      body: JSON.stringify({ text: selection.text, ...selection.context }),
      signal,
    }),
  annotationStream: async (
    id: string,
    signal: AbortSignal,
    onRevision: (revision: string) => void,
  ) => {
    const response = await diagnosticFetch(
      `/api/documents/${encodeURIComponent(id)}/annotations/stream`,
      {
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          Accept: "text/event-stream",
        },
        signal,
      },
    );
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get("content-type")?.startsWith("text/event-stream")
    )
      throw new Error(`无法订阅批注 (${response.status})`);
    return consumeAnnotationStream(response.body, signal, onRevision);
  },
  translationStream: async (
    id: string,
    signal: AbortSignal,
    onEvent: (event: TranslationEvent) => void,
    hrefs?: string[],
  ) => {
    const response = await diagnosticFetch(
      `/api/documents/${encodeURIComponent(id)}/translations/stream?preview=1${hrefs?.length ? `&${new URLSearchParams(hrefs.map((href) => ["href", href]))}` : ""}`,
      {
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          Accept: "text/event-stream",
        },
        signal,
      },
    );
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get("content-type")?.startsWith("text/event-stream")
    ) {
      throw new Error(`无法订阅译文 (${response.status})`);
    }
    return consumeTranslationStream(response.body, signal, onEvent);
  },
  epubChapters: (id: string, signal?: AbortSignal) =>
    request<import("@neoread/core").EPUBChapters>(
      `/api/documents/${encodeURIComponent(id)}/epub-chapters?summary=1`,
      { signal },
    ),
  epubChapter: (id: string, href: string, signal?: AbortSignal) =>
    request<{
      html: string;
      blocks?: import("@neoread/core").EPUBReadingBlock[];
    }>(
      `/api/documents/${encodeURIComponent(id)}/epub-chapter?href=${encodeURIComponent(href)}`,
      { signal },
    ),
  epubBlocks: (id: string, signal?: AbortSignal) =>
    request<import("@neoread/core").EPUBReadingBlock[]>(
      `/api/documents/${id}/epub-blocks`,
      { signal },
    ),
  translations: (id: string, signal?: AbortSignal) =>
    request<import("@neoread/core").TranslationBlock[]>(
      `/api/documents/${id}/translations`,
      { signal },
    ),
  /** `annotations` adds translated marks for the print renderer only. */
  exportTranslation: (
    id: string,
    format: "markdown" | "zip",
    signal?: AbortSignal,
    { annotations = false }: { annotations?: boolean } = {},
  ) => fetchMarkdownExport(id, format, signal, undefined, annotations),
  exportMarkdownArchive: (
    id: string,
    sources: ("original" | "translation")[],
    notesMarkdown: string,
    signal?: AbortSignal,
  ) => fetchMarkdownExport(id, "zip", signal, { sources, notesMarkdown }),
  /** The original EPUB; `navigation` (when set) replaces its table of contents. */
  exportEPUB: (
    id: string,
    navigation: EPUBExportEntry[] | null,
    signal?: AbortSignal,
  ) =>
    fetchExport(
      `/api/documents/${encodeURIComponent(id)}/export/epub`,
      signal,
      {
        navigation,
      },
    ),
  translate: (id: string, blockId = "", force = false) =>
    request<{ queued: boolean }>(`/api/documents/${id}/translations`, {
      method: "POST",
      body: JSON.stringify({ blockId, force }),
    }),
  /** Converts one block's image now, leaving any text translation untouched. */
  convert: (id: string, blockId: string) =>
    request<{ queued: boolean }>(`/api/documents/${id}/conversions`, {
      method: "POST",
      body: JSON.stringify({ blockId }),
    }),
  /** Queues the entire page range through the shared translation workers. */
  translateRange: (
    id: string,
    fromPage: number,
    toPage: number,
    retranslate = false,
  ) =>
    request<{
      queued: number;
      characters: number;
      nextPage: number;
      /** The chapter's pages are parsed first, then translated. */
      parsing: boolean;
    }>(`/api/documents/${id}/translations/range`, {
      method: "POST",
      body: JSON.stringify({ fromPage, toPage, retranslate }),
    }),
  translateEPUBChapter: (
    id: string,
    location: import("@neoread/core").EPUBLocation,
    retranslate = false,
  ) =>
    request<{ queued: number; characters: number; hasMore: boolean }>(
      `/api/documents/${id}/translations/chapter`,
      {
        method: "POST",
        body: JSON.stringify({
          retranslate,
          location: {
            type: "epub",
            href: location.href,
            blockId: location.blockId,
            start: location.start,
            end: location.end,
          },
        }),
      },
    ),
  /** Translation counts of the book chapter at an EPUB location or PDF range. */
  chapterTranslationStatus: (
    id: string,
    chapter:
      | { location: import("@neoread/core").EPUBLocation }
      | { fromPage: number; toPage: number },
    signal?: AbortSignal,
  ) =>
    request<ChapterTranslationStatus>(
      `/api/documents/${id}/translations/chapter-status`,
      {
        method: "POST",
        body: JSON.stringify(
          "location" in chapter
            ? {
                location: {
                  type: "epub",
                  href: chapter.location.href,
                  blockId: chapter.location.blockId,
                },
              }
            : chapter,
        ),
        signal,
      },
    ),
  assistance: (id: string) =>
    request<Processing>(`/api/documents/${id}/assistance`),
  setAssistance: (
    id: string,
    action: "start" | "pause" | "resume" | "retranslate",
  ) =>
    request<Processing>(`/api/documents/${id}/assistance`, {
      method: "POST",
      body: JSON.stringify({ action }),
    }),
  overviewJobs: () => request<OverviewJob[]>("/api/overviews"),
  documentOverview: (id: string) =>
    request<DocumentOverview>(
      `/api/documents/${encodeURIComponent(id)}/overview`,
    ),
  generateOverview: (id: string, regenerate = false) =>
    request<DocumentOverview>(
      `/api/documents/${encodeURIComponent(id)}/overview`,
      { method: "POST", body: JSON.stringify({ regenerate }) },
    ),
  cancelOverview: (id: string) =>
    request<void>(`/api/documents/${encodeURIComponent(id)}/overview/job`, {
      method: "DELETE",
    }),
  processing: (signal?: AbortSignal) =>
    request<Processing[]>("/api/processing", { signal }),
  /** Accepts a background reparse; the server decides any translation follow-up from current settings. */
  reparseDocument: (id: string) =>
    request<Processing>(`/api/documents/${encodeURIComponent(id)}/reparse`, {
      method: "POST",
    }),
  process: (id: string) =>
    request<Processing>(`/api/documents/${id}/processing`, { method: "POST" }),
  blocks: (id: string, signal?: AbortSignal) =>
    request<PDFBlock[]>(`/api/documents/${id}/blocks`, { signal }),
  /** Whether the document already reads in the reader's first language. */
  documentLanguage: (id: string, language: "zh" | "en", signal?: AbortSignal) =>
    request<{ sameLanguage: boolean }>(
      `/api/documents/${id}/language?language=${language}`,
      { signal },
    ),
  aiConfig: (signal?: AbortSignal) =>
    request<AIConfig>("/api/ai/config", { signal }),
  agentQuota: (provider: "codex" | "claude", signal?: AbortSignal) =>
    request<
      paths["/api/ai/quota"]["get"]["responses"][200]["content"]["application/json"]
    >(`/api/ai/quota?provider=${provider}`, { signal }),
  agentModels: (
    provider: string,
    signal?: AbortSignal,
    refresh = false,
    cacheOnly = false,
    force = false,
  ) =>
    request<AgentModel[]>(
      `/api/ai/models?provider=${encodeURIComponent(provider)}${refresh ? "&refresh=true" : ""}${cacheOnly ? "&cached=true" : ""}${force ? "&force=true" : ""}`,
      { signal },
    ),
  saveAIConfig: (config: AIConfig) =>
    request<AIConfig>("/api/ai/config", {
      method: "PUT",
      body: JSON.stringify(config),
    }),
  testAI: (
    provider: string,
    capability?: "text" | "vision" | "tools",
    model?: string,
    timeoutSeconds?: number,
  ) => {
    const query = new URLSearchParams();
    if (capability) query.set("capability", capability);
    if (model) query.set("model", model);
    if (timeoutSeconds !== undefined)
      query.set("timeoutSeconds", String(timeoutSeconds));
    return request<AICapability>(
      `/api/ai/test/${provider}${query.size ? `?${query}` : ""}`,
      { method: "POST" },
    );
  },
  documents: async (): Promise<Document[]> => {
    const { data, error } = await client.GET("/api/documents");
    if (error) throw new Error(error.error);
    return data;
  },
  /** Papers over 100 pages or 100 MB fail with code "large-paper" unless allowLarge. */
  import: (
    file: File,
    library: LibraryMode = "books",
    allowLarge = false,
    folder = "",
  ) => {
    const form = new FormData();
    form.append("library", library);
    if (allowLarge) form.append("allowLarge", "1");
    if (folder.startsWith("smart:"))
      form.append("smartCategory", folder.slice(6));
    else if (folder)
      form.append(
        "folder",
        folder.startsWith("folder:") ? folder.slice(7) : folder,
      );
    form.append("file", file);
    return request<Document>("/api/documents", { method: "POST", body: form });
  },
  /** Import a paper from an arXiv ID, DOI, paper link, PDF link or title. */
  resolveDocument: (
    ref: string,
    options?: {
      library: LibraryMode;
      allowLarge: boolean;
      folder?: string;
      smartCategory?: string;
    },
  ) =>
    request<Document>("/api/documents/resolve", {
      method: "POST",
      body: JSON.stringify({ ref, ...options }),
    }),
  lookupMetadata: (id: string) =>
    request<Document>(
      `/api/documents/${encodeURIComponent(id)}/metadata/lookup`,
      { method: "POST" },
    ),
  removeDocument: (id: string, clearChat?: boolean) =>
    request<void>(
      `/api/documents/${encodeURIComponent(id)}${clearChat ? "?clearChat=true" : ""}`,
      { method: "DELETE" },
    ),
  purgeTrashedDocument: (id: string, clearChat?: boolean) =>
    request<undefined>(
      `/api/trash/${encodeURIComponent(id)}${clearChat ? "?clearChat=true" : ""}`,
      { method: "DELETE" },
    ),
  trashDocument: (id: string) =>
    request<Document>(`/api/documents/${encodeURIComponent(id)}/trash`, {
      method: "POST",
    }),
  relateDocuments: (id: string, other: string) =>
    request<Document>(
      `/api/documents/${encodeURIComponent(id)}/related/${encodeURIComponent(other)}`,
      { method: "PUT" },
    ),
  unrelateDocuments: (id: string, other: string) =>
    request<Document>(
      `/api/documents/${encodeURIComponent(id)}/related/${encodeURIComponent(other)}`,
      { method: "DELETE" },
    ),
  mergeDocuments: (id: string, from: string[]) =>
    request<{ document: Document; trashed: string[] }>(
      `/api/documents/${encodeURIComponent(id)}/merge`,
      { method: "POST", body: JSON.stringify({ from }) },
    ),
  restoreDocument: (id: string) =>
    request<Document>(`/api/documents/${encodeURIComponent(id)}/restore`, {
      method: "POST",
    }),
  trash: (library: LibraryMode) =>
    request<Document[]>(`/api/trash?library=${library}`),
  emptyTrash: (library: LibraryMode, clearChat?: boolean) =>
    request<{ removed: number }>(
      `/api/trash?library=${library}${clearChat ? "&clearChat=true" : ""}`,
      { method: "DELETE" },
    ),
  classify: (id: string) =>
    request<Document>(`/api/documents/${id}/classification`, {
      method: "POST",
    }),
  update: (
    id: string,
    patch: {
      title?: string;
      author?: string;
      category?: Document["category"];
      tags?: string[];
      folders?: string[];
      expectedFolders?: string[];
      favorite?: boolean;
      progress?: DocumentLocation;
      percentage?: number;
      library?: LibraryMode;
      metadata?: Partial<
        Pick<
          PaperMetadata,
          PaperMetadataField | "suggestedTitle" | "dismissedRelated"
        >
      >;
      readingStatus?: ReadingStatus;
    },
    options: { signal?: AbortSignal } = {},
  ) =>
    request<Document>(`/api/documents/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
      signal: options.signal,
    }),
  saveCover: (id: string, image: Blob) =>
    request<void>(`/api/documents/${encodeURIComponent(id)}/cover`, {
      method: "PUT",
      headers: { "Content-Type": "image/jpeg" },
      body: image,
    }),
  migrateLegacyAnnotations: () =>
    request<{ migrated: number; skipped: number; failed: number }>(
      "/api/annotations/migrate-legacy",
      { method: "POST" },
    ),
  recoverAnnotations: (id: string, force = false) =>
    request<{ checked: boolean }>(`/api/documents/${id}/annotations/recover`, {
      method: "POST",
      body: JSON.stringify({ force }),
    }),
  annotations: (id: string, signal?: AbortSignal) =>
    request<Annotation[]>(`/api/documents/${id}/annotations`, { signal }),
  annotate: (
    id: string,
    annotation: Pick<
      Annotation,
      "kind" | "location" | "quote" | "note" | "color"
    > &
      Pick<Partial<Annotation>, "answerId">,
  ) =>
    annotationRequest<components["schemas"]["SavedAnnotation"]>(
      `/api/documents/${id}/annotations`,
      {
        method: "POST",
        body: JSON.stringify(annotation),
      },
    ),
  updateAnnotationNote: (id: string, annotation: string, note: string) =>
    annotationRequest<Annotation>(
      `/api/documents/${id}/annotations/${annotation}`,
      {
        method: "PATCH",
        body: JSON.stringify({ note }),
      },
    ),
  updateAnnotation: (
    id: string,
    annotation: string,
    patch: {
      note?: string;
      answerId?: string;
      /** Appends a chat answer to the note once; not with note or answerId. */
      appendAnswer?: { id: string; text: string };
      resolved?: boolean;
      color?: string;
      tags?: string[];
    },
  ) =>
    annotationRequest<Annotation>(
      `/api/documents/${id}/annotations/${annotation}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),
  /**
   * Replaces an annotation's note card; null clears it. Card moves are layout,
   * not edits, so they skip the undo session.
   */
  updateAnnotationCard: (
    id: string,
    annotation: string,
    card: AnnotationCard | null,
    signal?: AbortSignal,
  ) =>
    request<Annotation>(
      `/api/documents/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annotation)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ card }),
        signal,
      },
    ),
  documentNote: (id: string) =>
    request<{ body: string; updatedAt?: string }>(
      `/api/documents/${encodeURIComponent(id)}/note`,
    ),
  saveDocumentNote,
  undoAnnotation: (id: string, kind?: "ink") =>
    annotationRequest<{ undone: boolean; annotations: Annotation[] }>(
      `/api/documents/${encodeURIComponent(id)}/annotations/undo${kind ? "?kind=ink" : ""}`,
      { method: "POST" },
    ),
  removeAnnotation: (id: string, annotation: string) =>
    annotationRequest<void>(`/api/documents/${id}/annotations/${annotation}`, {
      method: "DELETE",
    }),
  search: (id: string, query: string) =>
    request<SearchResult[]>(
      `/api/documents/${id}/search?q=${encodeURIComponent(query)}`,
    ),
  installedSkills: (signal?: AbortSignal) =>
    request<InstalledSkill[]>("/api/skills/installed", { signal }),
  installSkill: (url: string, approved: boolean) =>
    request<SkillSummary>("/api/skills/install", { method: "POST", body: JSON.stringify({ url, approved }) }),
  skillFile: (name: string, signal?: AbortSignal) =>
    request<{content: string}>(`/api/skills/installed/${encodeURIComponent(name)}`, { signal }),
  setSkillEnabled: (name: string, enabled: boolean) =>
    request<undefined>("/api/skills/enabled", { method: "POST", body: JSON.stringify({ name, enabled }) }),
  mcpSettings: (signal?: AbortSignal) =>
    request<McpSettings>("/api/mcp", { signal }),
  saveMcp: (change: McpChange) =>
    request<McpSettings>("/api/mcp", { method: "POST", body: JSON.stringify(change) }),
  skills: (signal?: AbortSignal, sessionId?: string, workspaceId?: string) => {
    const query = new URLSearchParams();
    if (sessionId) query.set("sessionId", sessionId);
    else if (workspaceId) query.set("workspaceId", workspaceId);
    return request<SkillSummary[]>(`/api/skills${query.size ? `?${query}` : ""}`, { signal });
  },
  draftSkill: (
    input: components["schemas"]["DraftSkillRequest"],
    signal?: AbortSignal,
  ) =>
    request<SkillDraft>("/api/skills/draft", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),
  saveSkill: (
    input: components["schemas"]["SaveSkillRequest"],
    signal?: AbortSignal,
  ) =>
    request<SkillSummary>("/api/skills", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),
  messages: (id: string, signal?: AbortSignal) =>
    request<Message[]>(`/api/documents/${id}/messages`, { signal }),
  defaultChatWorkDirectory: () =>
    request<{ directory: string }>("/api/chat-workspaces/default-directory", {
      method: "POST",
    }),
  chooseChatWorkDirectory: (signal?: AbortSignal) =>
    request<{ directory: string }>("/api/chat-workspaces/choose-directory", {
      method: "POST",
      signal,
    }),
  chatWorkspaces: (signal?: AbortSignal) =>
    request<components["schemas"]["ChatWorkspace"][]>("/api/chat-workspaces", {
      signal,
    }),
  registerChatWorkspace: (directory: string) =>
    request<components["schemas"]["ChatWorkspace"]>("/api/chat-workspaces", {
      method: "POST",
      body: JSON.stringify({ directory }),
    }),
  renameChatWorkspace: (id: string, name: string) =>
    request<components["schemas"]["ChatWorkspace"]>(
      `/api/chat-workspaces/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
    ),
  deleteChatWorkspaceSessions: (id: string) =>
    request<{ deleted: number }>(
      `/api/chat-workspaces/${encodeURIComponent(id)}/sessions`,
      { method: "DELETE" },
    ),
  removeChatWorkspace: (id: string) =>
    request<{ ok: boolean }>(`/api/chat-workspaces/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  workbenchActivity: (signal?: AbortSignal) =>
    request<WorkbenchActivity[]>("/api/workbench/activity", { signal }),
  dismissWorkbenchActivity: (runId: string) =>
    request<undefined>(`/api/workbench/activity/${encodeURIComponent(runId)}`, {
      method: "DELETE",
    }),
  workbenchArtifacts: (signal?: AbortSignal) =>
    request<WorkbenchArtifact[]>(workbenchArtifactsPath, { signal }),
  workbenchArtifact: (id: string, signal?: AbortSignal) =>
    request<WorkbenchArtifactDetail>(artifactPath(id), { signal }),
  saveWorkbenchArtifact: (sessionId: string, messageId: string) =>
    request<WorkbenchArtifactDetail>(workbenchArtifactsPath, {
      method: "POST",
      body: JSON.stringify({ sessionId, messageId }),
    }),
  updateWorkbenchArtifact: (id: string, changes: { content: string; revision: string }) =>
    request<WorkbenchArtifactDetail>(artifactPath(id), {
      method: "PATCH",
      body: JSON.stringify(changes),
    }),
  deleteWorkbenchReport: (id: string): Promise<void> =>
    request<undefined>(artifactPath(id), { method: "DELETE" }),
  workbenchArtifactFile: async (id: string, signal?: AbortSignal) => {
    const response = await diagnosticFetch(`${artifactPath(id)}/file`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
      signal,
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      const message = body && typeof body === "object" && "error" in body &&
        typeof body.error === "string" ? body.error : `无法读取产出 (${response.status})`;
      throw new RequestError(message, undefined, undefined, response.status);
    }
    return response.blob();
  },
  copyWorkbenchArtifact: (id: string) =>
    request<WorkbenchArtifactDetail>(`${artifactPath(id)}/copy`, { method: "POST" }),
  workbenchAutomations: (signal?: AbortSignal) =>
    request<WorkbenchAutomation[]>(workbenchAutomationsPath, { signal }),
  createWorkbenchAutomation: (input: WorkbenchAutomationInput) =>
    request<WorkbenchAutomation>(workbenchAutomationsPath, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateWorkbenchAutomation: (id: string, patch: Partial<WorkbenchAutomationInput> & { enabled?: boolean }) =>
    request<WorkbenchAutomation>(automationPath(id), {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteWorkbenchAutomation: (id: string): Promise<void> =>
    request<undefined>(automationPath(id), { method: "DELETE" }),
  runWorkbenchAutomation: (id: string) =>
    request<WorkbenchAutomationRun>(`${automationPath(id)}/run`, { method: "POST" }),
  workbenchAutomationRuns: (id: string, signal?: AbortSignal) =>
    request<WorkbenchAutomationRun[]>(`${automationPath(id)}/runs`, { signal }),
  workbenchAutomationRunsForSession: (sessionId: string, signal?: AbortSignal) =>
    request<WorkbenchAutomationRun[]>(
      `${workbenchAutomationsPath}/runs?${new URLSearchParams({ sessionId })}`,
      { signal },
    ),
  chatSessions: (documentId = "", signal?: AbortSignal, workspaceId?: string) => {
    const query = new URLSearchParams();
    if (documentId) query.set("documentId", documentId);
    if (workspaceId) query.set("workspaceId", workspaceId);
    return request<DocumentChatSession[]>(
      `${chatSessionsPath}${query.size ? `?${query}` : ""}`,
      { signal },
    );
  },
  chatSession: (sessionId: string, signal?: AbortSignal) =>
    request<DocumentChatSession>(chatSessionPath(sessionId), { signal }),
  createChatSession: (
    documentId: string,
    provider: string,
    title?: string,
    workspaceId?: string,
  ) =>
    request<DocumentChatSession>(chatSessionsPath, {
      method: "POST",
      body: JSON.stringify({ provider, title, workspaceId, documentId: documentId || undefined }),
    }),
  updateChatSession: (
    _documentId: string,
    sessionId: string,
    patch: ChatSessionPatch,
  ) =>
    request<DocumentChatSession>(chatSessionPath(sessionId), {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteChatSession: (_documentId: string, sessionId: string) =>
    request<{ ok: boolean }>(chatSessionPath(sessionId), {
      method: "DELETE",
    }),
  forkChatSession: (sessionId: string) =>
    request<DocumentChatSession>(`${chatSessionPath(sessionId)}/fork`, {
      method: "POST",
    }),
  sessionMessages: (_documentId: string, sessionId: string, signal?: AbortSignal) =>
    request<Message[]>(`${chatSessionPath(sessionId)}/messages`, { signal }),
  applyWorkbenchFolderPlan: (sessionId: string, messageId: string) =>
    request<WorkbenchFolderPlan>(
      `${chatSessionPath(sessionId)}/messages/${encodeURIComponent(messageId)}/folder-plan/apply`,
      { method: "POST" },
    ),
  startChatRun: (
    focusedDocumentId: string,
    sessionId: string,
    input: Pick<Message, "libraries" | "documentIds"> & {
      /** Explicit question snapshot overrides the positional focus, even when empty. */
      focusedDocumentId?: string;
      provider: string;
      approvalPolicy?: ChatRun["approvalPolicy"];
      prompt: string;
      skill?: string;
      context: string;
      userMessageId?: string;
      webSearch?: boolean;
      references?: SourceReference[];
      attachments?: string[];
      files?: File[];
      readingLocation?: DocumentLocation;
    },
  ) => {
    const { files, ...question } = input;
    question.focusedDocumentId ??= focusedDocumentId;
    const json = JSON.stringify(question);
    let body: string | FormData = json;
    if (files?.length) {
      body = new FormData();
      body.append("input", json);
      for (const file of files) body.append("files", file);
    }
    return request<ChatRun>(`${chatSessionPath(sessionId)}/chat`, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(30_000),
    });
  },
  continueChatRun: (
    _documentId: string,
    sessionId: string,
    runId: string,
    signal?: AbortSignal,
  ) =>
    request<ChatRun>(
      `${chatRunPath(sessionId, runId)}/continue`,
      {
        method: "POST",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000),
      },
    ),
  cancelChatRun: (_documentId: string, sessionId: string, runId: string) =>
    request<{ ok: boolean }>(
      `${chatRunPath(sessionId, runId)}/cancel`,
      { method: "POST", signal: AbortSignal.timeout(30_000) },
    ),
  resolveChatApproval: (
    _documentId: string,
    sessionId: string,
    runId: string,
    approvalId: string,
    decision: ChatApprovalDecision,
    signal: AbortSignal,
  ) =>
    request<{ ok: true }>(
      `${chatRunPath(sessionId, runId)}/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: "POST",
        body: JSON.stringify({ decision }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      },
    ),
  steerChatRun: (
    _documentId: string,
    sessionId: string,
    runId: string,
    input: Pick<ChatRunInstruction, "id" | "text">,
    signal?: AbortSignal,
  ) =>
    request<ChatRunInstruction>(`${chatRunPath(sessionId, runId)}/steer`, {
      method: "POST",
      body: JSON.stringify(input),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000),
    }),
  liveReadSource: (
    _documentId: string,
    session: string,
    run: string,
    attempt: string,
    source: string,
    signal?: AbortSignal,
  ) =>
    request<SourceReference>(
      `${chatRunPath(session, run)}/read-sources/${encodeURIComponent(attempt)}/${encodeURIComponent(source)}`,
      { signal },
    ),
  resolveLibraryPassage: (resource: LibraryResourceRef) =>
    request<DocumentLocation>(
      `/api/documents/${encodeURIComponent(resource.documentId)}/library-passage`,
      {
        method: "POST",
        body: JSON.stringify({
          blockId: resource.blockId,
          page: resource.page,
          href: resource.href,
          contentHash: resource.contentHash,
        }),
      },
    ),
  validateEvidence: (id: string, message: string, source: string) =>
    request<{ valid: boolean }>(
      `/api/documents/${encodeURIComponent(id)}/messages/${encodeURIComponent(message)}/sources/${encodeURIComponent(source)}`,
    ),
  validateEphemeralSource: (
    id: string,
    source: SourceReference,
    signal?: AbortSignal,
  ) =>
    request<{ valid: boolean; location?: DocumentLocation }>(
      `/api/documents/${encodeURIComponent(id)}/sources/validate`,
      {
        method: "POST",
        body: JSON.stringify({
          pageImage: source.pageImage,
          sourceId: source.sourceId,
          blockId: source.blockId,
          corpusRevision: source.corpusRevision ?? "",
          contentHash: source.contentHash ?? "",
          text: source.text,
        }),
        signal,
      },
    ),
  providers: () => request<Provider[]>("/api/providers"),
  disconnectPiProvider: (provider: string) =>
    request<void>(`/api/ai/auth/${encodeURIComponent(provider)}`, {
      method: "DELETE",
    }),
  connectPiProvider: async (
    provider: string,
    signal: AbortSignal,
    onEvent: (
      event:
        | { type: "auth_url" | "device_code"; url: string; code?: string }
        | { type: "progress"; phase: "authorizing" | "exchanging" },
    ) => void,
  ) => {
    const response = await diagnosticFetch(
      `/api/ai/auth/${encodeURIComponent(provider)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
          Accept: "application/x-ndjson",
        },
        body: "{}",
        signal,
      },
    );
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new RequestError(data.error || "无法连接模型服务");
    }
    if (!response.body) throw new RequestError("模型连接没有返回结果");
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .getReader();
    let pending = "";
    let complete = false;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const lines = (pending + chunk.value).split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const event = JSON.parse(line);
          if (complete) throw new RequestError("模型连接返回无效状态");
          if (
            (event.type === "auth_url" || event.type === "device_code") &&
            typeof event.url === "string"
          )
            onEvent(event);
          else if (
            event.type === "progress" &&
            (event.phase === "authorizing" || event.phase === "exchanging")
          )
            onEvent(event);
          else if (event.type === "complete") complete = true;
          else if (event.type === "error")
            throw new PiLoginError(
              typeof event.error === "string" ? event.error : "连接失败",
              Number.isInteger(event.upstreamStatus) &&
                event.upstreamStatus >= 400 &&
                event.upstreamStatus <= 599
                ? event.upstreamStatus
                : undefined,
              typeof event.upstreamErrorBody === "string"
                ? event.upstreamErrorBody
                : undefined,
            );
          else throw new RequestError("模型连接返回无效状态");
        }
      }
      if (!complete || pending) throw new RequestError("模型连接未确认");
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  },
  /** Rename a category across a library, or remove it when `to` is omitted. */
  changeLibraryFolder: (
    library: LibraryMode,
    from: string,
    to?: string,
    /** The library's sidebar preferences, saved in the same transaction. */
    preferences?: LibraryPreferences[LibraryMode],
  ) =>
    request<{ changed: number }>(`/api/libraries/${library}/folders`, {
      method: "POST",
      body: JSON.stringify({ from, to, preferences }),
    }),
  changeLibraryTag: (
    library: LibraryMode,
    from: string,
    to?: string,
    expectedDocumentIds?: string[],
  ) =>
    request<{ changed: number }>(`/api/libraries/${library}/tags`, {
      method: "POST",
      body: JSON.stringify({ from, to, expectedDocumentIds }),
    }),
  backfillPaperTitles: () =>
    request<{ translated: number; failed: number }>(
      "/api/libraries/papers/title-translations",
      { method: "POST" },
    ),
  libraryPreferences: () =>
    request<LibraryPreferences>("/api/preferences/library"),
  saveLibraryPreferences: (preferences: LibraryPreferences) =>
    request<LibraryPreferences>("/api/preferences/library", {
      method: "PUT",
      body: JSON.stringify(preferences),
    }),
  shortcutPreferences: () =>
    request<Record<string, { key: string; shift: boolean }>>(
      "/api/preferences/shortcuts",
    ),
  saveShortcutPreferences: (
    preferences: Record<string, { key: string; shift: boolean }>,
  ) =>
    request<Record<string, { key: string; shift: boolean }>>(
      "/api/preferences/shortcuts",
      { method: "PUT", body: JSON.stringify(preferences) },
    ),
  fontPreferences: () =>
    request<{ families?: string[] }>("/api/preferences/fonts"),
  footnoteTemplates: () =>
    request<{ templates?: FootnoteTemplate[] }>(
      "/api/preferences/footnote-templates",
    ),
  saveFootnoteTemplates: (templates: FootnoteTemplate[]) =>
    request<{ templates: FootnoteTemplate[] }>(
      "/api/preferences/footnote-templates",
      {
        method: "PUT",
        body: JSON.stringify({ templates }),
      },
    ),
  customPromptPreferences: () =>
    request<{ prompts?: CustomPrompt[] }>("/api/preferences/chat-prompts"),
  saveCustomPromptPreferences: (prompts: CustomPrompt[]) =>
    request<{ prompts: CustomPrompt[] }>("/api/preferences/chat-prompts", {
      method: "PUT",
      body: JSON.stringify({ prompts }),
    }),
  saveFontPreferences: (preferences: { families: string[] }) =>
    request<{ families: string[] }>("/api/preferences/fonts", {
      method: "PUT",
      body: JSON.stringify(preferences),
    }),
  guidePreferences: () => request<GuidePreferences>("/api/preferences/guide"),
  saveGuidePreferences: (preferences: GuidePreferences) =>
    request<GuidePreferences>("/api/preferences/guide", {
      method: "PUT",
      body: JSON.stringify(preferences),
    }),
  citeEvents: async (
    signal: AbortSignal,
    onEvent: (event: CiteEvent) => void,
  ) => {
    const response = await diagnosticFetch("/api/cite/events", {
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        Accept: "text/event-stream",
      },
      signal,
    });
    if (!response.ok || !response.body)
      throw new Error(`无法连接引用插件 (${response.status})`);
    return consumeCiteEvents(response.body, signal, onEvent);
  },
  /** One document operation in the Word or WPS plugin; resolves with its result. */
  citeCall: (transaction: string, operation: object) =>
    request<unknown>(
      `/api/cite/transactions/${encodeURIComponent(transaction)}/call`,
      {
        method: "POST",
        body: JSON.stringify({ ...operation, transaction }),
      },
    ),
  citeComplete: (
    transaction: string,
    result: { activate: boolean; error?: string },
  ) =>
    request<void>(
      `/api/cite/transactions/${encodeURIComponent(transaction)}/complete`,
      { method: "POST", body: JSON.stringify(result) },
    ),
  ocr: () => request<OCRStatus>("/api/ocr"),
  updateOCR: (payload: OCRAction) =>
    request<OCRStatus>("/api/ocr", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  gpu: () => request<GPUStatus>("/api/gpu"),
  updateGPU: (payload: GPUAction) =>
    request<GPUStatus>("/api/gpu", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  settings: () => request<Partial<ReaderTheme>>("/api/settings"),
  saveSettings: (
    theme: ReaderTheme,
    options: { signal?: AbortSignal } = {},
  ) =>
    request<ReaderTheme>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(theme),
      signal: options.signal,
    }),
};
export async function chat(
  id: string,
  provider: string,
  prompt: string,
  context: string,
  signal: AbortSignal,
  onDelta: (text: string) => void,
  references: SourceReference[] = [],
  attachments: string[] = [],
  onFallback?: (message: string) => void,
  onEvent?: (event: ChatStreamEvent) => void,
  readingLocation?: DocumentLocation,
  userMessageId?: string,
  webSearch?: boolean,
  skill?: string,
) {
  const response = await diagnosticFetch(`/api/documents/${id}/chat`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      provider,
      prompt,
      context,
      references,
      readingLocation,
      attachments,
      userMessageId,
      webSearch,
      skill,
    }),
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `AI 请求失败 (${response.status})`);
  }
  if (!response.body) throw new Error("没有收到 AI 输出");
  try {
    await consumeChatStream(response.body, signal, (event) => {
      onEvent?.(event);
      if (event.event === "delta") onDelta(event.data.text);
      if (event.event === "fallback") onFallback?.(event.data.message);
    });
    reportDiagnostic({
      level: "info",
      event: "chat.stream_finish",
      requestId: response.headers.get("X-NeoRead-Request-ID") || undefined,
    });
  } catch (error) {
    reportDiagnostic({
      level: signal.aborted ? "info" : "error",
      event: signal.aborted ? "chat.stream_cancelled" : "chat.stream_failed",
      requestId: response.headers.get("X-NeoRead-Request-ID") || undefined,
      ...diagnosticError(error),
    });
    throw error;
  }
}

/** Attach/replay a run without starting another model request. */
export async function watchChatRun(
  _documentId: string,
  sessionId: string,
  runId: string,
  signal: AbortSignal,
  emit: (event: ChatStreamEvent) => void,
) {
  const response = await diagnosticFetch(
    `${chatRunPath(sessionId, runId)}/events`,
    { headers: { Authorization: `Bearer ${sessionToken}` }, signal },
  );
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const message = data.error || `读取运行失败 (${response.status})`;
    if (
      response.status !== 408 &&
      response.status !== 429 &&
      response.status < 500
    )
      throw new ChatStreamError(message, "provider");
    throw new Error(message);
  }
  if (!response.body) throw new Error("没有收到运行事件");
  await consumeChatStream(response.body, signal, emit);
}

export type SideChatTurn = {
  role: "user" | "assistant";
  content: string;
  resources?: LibraryResourceRef[];
};

export interface SideChatInput {
  provider: string;
  prompt: string;
  context?: string;
  baseMessageId?: string;
  focusedDocumentId?: string;
  readingLocation?: DocumentLocation;
  webSearch?: boolean;
  history?: SideChatTurn[];
  maxResourceNumber?: number;
}

/** Streams an ephemeral side-thread turn inheriting the parent session's context without persisting. */
export async function sideChat(
  sessionId: string,
  input: SideChatInput,
  signal: AbortSignal,
  emit: (event: ChatStreamEvent) => void,
) {
  const response = await diagnosticFetch(
    `/api/chat-sessions/${encodeURIComponent(sessionId)}/side-chat`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      signal,
    },
  );
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `AI 请求失败 (${response.status})`);
  }
  if (!response.body) throw new Error("没有收到 AI 输出");
  try {
    await consumeChatStream(response.body, signal, emit);
    reportDiagnostic({
      level: "info",
      event: "chat.side_chat.stream_finish",
      requestId: response.headers.get("X-NeoRead-Request-ID") || undefined,
    });
  } catch (error) {
    reportDiagnostic({
      level: signal.aborted ? "info" : "error",
      event: signal.aborted
        ? "chat.side_chat.stream_cancelled"
        : "chat.side_chat.stream_failed",
      requestId: response.headers.get("X-NeoRead-Request-ID") || undefined,
      ...diagnosticError(error),
    });
    throw error;
  }
}
