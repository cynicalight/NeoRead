import { reportDiagnostic } from "./diagnostics";
import { useEffect, useId, useRef, useState } from "react";
import {
  neoreadLink,
  type Annotation,
  type Document,
  type Message,
} from "@neoread/core";
import { randomUUID, api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Toggle } from "@neoread/ui/components/toggle";
import { Separator } from "@neoread/ui/components/separator";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { Check, Download, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { saveExportBlob, exportCancelled, fileTitle } from "./download";
import { copyText } from "./chat/clipboard";
import { readPaperNote } from "./paper-note-state";
import type { ChatExportSession } from "./notes-export";
import {
  documentExportMessages,
  documentExportSessions,
  type ExportSession,
} from "./annotated-pdf-export";
import { exportTranslatedPDF } from "./translated-pdf-export";
import {
  annotationExportKinds,
  selectedNotesMarkdown,
  exportMarkdownFile,
  exportOriginal,
  exportPlan,
  type AnnotationExportKind,
  type ExportChoice,
  type ExportTarget,
} from "./document-export";
import { pickedStyle } from "./picked";
import { t } from "./i18n";

const targetLabels = () =>
  ({
    original: t("原文"),
    translation: t("译文"),
    annotations: t("批注"),
    paperNote: t("笔记"),
    chat: t("Agent 对话"),
  }) satisfies Record<ExportTarget, string>;
const sourceRow: ExportTarget[] = ["original", "translation"];
const noteRow: ExportTarget[] = ["annotations", "paperNote", "chat"];
const formatLabels = () =>
  ({
    pdf: "PDF",
    epub: "EPUB",
    markdown: "Markdown",
    zip: t("含图ZIP"),
  }) satisfies Record<ExportChoice, string>;
const pressedStyle = `flex-1 ${pickedStyle}`;
type DialogFormat = keyof ReturnType<typeof formatLabels>;
const isSource = (target: ExportTarget): target is "original" | "translation" =>
  target === "original" || target === "translation";

const storageKey = "neoread.annotation-export-kinds";
const allKinds = Object.keys(annotationExportKinds()) as AnnotationExportKind[];
function savedKinds(): AnnotationExportKind[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) || "");
    if (Array.isArray(value))
      return value.filter((item): item is AnnotationExportKind =>
        allKinds.includes(item),
      );
  } catch {
    /* Use all kinds initially. */
  }
  return allKinds;
}

/** A selected item that has nothing to export; batch exports skip it. */
class NothingToExport extends Error {}

export function ExportDocumentDialog({
  documents,
  annotations,
  link,
  onClose,
}: {
  documents: Document[];
  annotations?: Annotation[];
  link?: (annotation: Annotation) => string;
  onClose: () => void;
}) {
  const [doc] = documents;
  const batch = documents.length > 1;
  const formatOptions: DialogFormat[] = [
    ...(documents.some((d) => d.type === "pdf") ? (["pdf"] as const) : []),
    ...(documents.some((d) => d.type === "epub") ? (["epub"] as const) : []),
    "markdown",
    "zip",
  ];
  const [kinds, setKinds] = useState(savedKinds);
  const [targets, setTargets] = useState<ExportTarget[]>(["original"]);
  const [formats, setFormats] = useState<DialogFormat[]>(["markdown"]);
  const [combineMarkdown, setCombineMarkdown] = useState(false);
  const plan = exportPlan(documents, targets, formats, combineMarkdown);
  const [originalAnnotations, setOriginalAnnotations] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sessions, setSessions] = useState<ExportSession[]>();
  const [excludedSessions, setExcludedSessions] = useState<Set<string>>(
    () => new Set(),
  );
  const [sessionsError, setSessionsError] = useState("");
  const sessionControlPrefix = useId();
  const chatSelected = targets.includes("chat");
  useEffect(() => {
    if (batch || !chatSelected || sessions || sessionsError) return;
    const controller = new AbortController();
    void documentExportSessions(doc.id, controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) setSessions(list);
      },
      () => {
        if (!controller.signal.aborted) setSessionsError(t("无法读取会话"));
      },
    );
    return () => controller.abort();
  }, [batch, chatSelected, doc.id, sessions, sessionsError]);
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [doc.id],
  );
  const close = () => {
    request.current?.abort();
    onClose();
  };
  const toggle = (kind: AnnotationExportKind, checked: boolean) => {
    const next = checked
      ? [...kinds, kind]
      : kinds.filter((item) => item !== kind);
    setKinds(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Session only. */
    }
  };
  const hasAnnotations =
    kinds.length > 0 &&
    (!annotations ||
      annotations.some((a) => kinds.includes(a.kind as AnnotationExportKind)));
  const annotationsUnavailable =
    targets.includes("annotations") && !hasAnnotations;
  const selectedSessions = sessions?.filter(
    ({ id }) => !excludedSessions.has(id),
  );
  const chatUnavailable = chatSelected && !batch && !selectedSessions?.length;
  const noteTargets = targets.filter((target) => !isSource(target));
  /** Lazily loads and caches one document's note content for this export. */
  const notesLoader = (doc: Document, signal: AbortSignal) => {
    let annotationData: Promise<[Annotation[], Message[]]> | undefined;
    let paperNoteData: Promise<string> | undefined;
    let chatData: Promise<ChatExportSession[]> | undefined;
    let sessionList: Promise<ExportSession[]> | undefined;
    const sessionMessages = new Map<string, Promise<Message[]>>();
    // Batch exports have no session picker and use every session.
    const sessionsOf = () =>
      (sessionList ??= sessions
        ? Promise.resolve(sessions)
        : documentExportSessions(doc.id, signal));
    const messagesFor = (session: ExportSession) => {
      let messages = sessionMessages.get(session.id);
      if (!messages) {
        messages = documentExportMessages(doc.id, session, signal);
        sessionMessages.set(session.id, messages);
      }
      return messages;
    };
    const loadAnnotations = async (): Promise<[Annotation[], Message[]]> => {
      const marks = annotations ?? (await api.annotations(doc.id, signal));
      const answerIds = new Set(
        kinds.includes("question")
          ? marks.flatMap((mark) =>
              mark.kind === "question" && mark.answerId ? [mark.answerId] : [],
            )
          : [],
      );
      if (!answerIds.size) return [marks, []];
      signal.throwIfAborted();
      const allSessions = await sessionsOf();
      signal.throwIfAborted();
      const histories = await Promise.all(
        allSessions.map(messagesFor),
      );
      return [
        marks,
        histories.flatMap((history) =>
          history.filter((message) =>
            message.role === "assistant" && answerIds.has(message.id),
          ),
        ),
      ];
    };
    const loadChat = async () => {
      const chosen = selectedSessions ?? (await sessionsOf());
      const conversations = await Promise.all(
        chosen.map(async (session) => ({
          title: session.title,
          createdAt: session.createdAt,
          messages: await messagesFor(session),
        })),
      );
      const nonempty = conversations.filter(({ messages }) => messages.length);
      if (!nonempty.length)
        throw new NothingToExport(t("没有可导出的 Agent 对话"));
      return nonempty;
    };
    return async (selected: ExportTarget[], includeTitle: boolean) => {
      const [marks, paperNote, chat] = await Promise.all([
        selected.includes("annotations")
          ? (annotationData ??= loadAnnotations())
          : undefined,
        selected.includes("paperNote")
          ? (paperNoteData ??= readPaperNote(doc.id))
          : "",
        selected.includes("chat") ? (chatData ??= loadChat()) : undefined,
      ]);
      signal.throwIfAborted();
      if (
        marks &&
        !marks[0].some((a) => kinds.includes(a.kind as AnnotationExportKind))
      )
        throw new NothingToExport(t("没有可导出的批注"));
      if (!marks && !chat && !paperNote.trim())
        throw new NothingToExport(t("没有可导出的论文笔记"));
      return selectedNotesMarkdown(
        doc,
        marks?.[0] ?? [],
        marks?.[1] ?? [],
        kinds,
        link ?? ((a) => neoreadLink({ id: doc.id, annotation: a.id })),
        { paperNote, chat, includeTitle },
      );
    };
  };
  const save = async (action: "download" | "copy") => {
    if (
      (action === "download" ? !plan.length : batch || !noteTargets.length) ||
      !targets.length ||
      request.current ||
      annotationsUnavailable ||
      chatUnavailable
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    let savedCount = 0;
    let skippedCount = 0;
    const failures: string[] = [];
    try {
      if (action === "copy") {
        try {
          const markdown = notesLoader(doc, controller.signal)(
            noteTargets,
            true,
          );
          if (
            !window.neoreadDesktop?.writeClipboardText &&
            typeof ClipboardItem === "function" &&
            navigator.clipboard?.write
          ) {
            // Pass the text promise immediately to retain the click's activation.
            const text = markdown.then(
              (value) => new Blob([value], { type: "text/plain" }),
            );
            await Promise.all([
              navigator.clipboard.write([
                new ClipboardItem({ "text/plain": text }),
              ]),
              text,
            ]);
            toast.success(t("已复制 Markdown"), { id: "neoread-clipboard" });
          } else {
            await copyText(await markdown, t("已复制 Markdown"));
          }
        } catch (error) {
          if (!controller.signal.aborted)
            setError(
              error instanceof Error ? error.message : t("复制失败，请重试"),
            );
        }
        return;
      }
      for (const doc of documents) {
        const notesFor = notesLoader(doc, controller.signal);
        for (const selection of targets) {
          for (const { format, bilingual } of plan.filter(
            (step) => step.doc === doc && step.target === selection,
          )) {
            if (controller.signal.aborted) return;
            const requestId = randomUUID();
            const started = performance.now();
            const report = (stage: string) =>
              reportDiagnostic({
                level: stage === "failed" ? "error" : "info",
                event: `document.export.${stage}`,
                requestId,
                durationMs: Math.round(performance.now() - started),
                detail: `target=${format === "zip" ? "combined" : selection} format=${bilingual ? "bilingual" : format}${batch ? ` batch=${documents.length}` : ""}`,
              });
            report("start");
            try {
              let delivery: "download" | "print" = "download";
              if (format === "zip") {
                const sources = targets.filter(isSource);
                const notes = noteTargets.length
                  ? await notesFor(noteTargets, sources.length === 0)
                  : "";
                const blob = await api.exportMarkdownArchive(
                  doc.id,
                  sources,
                  notes,
                  controller.signal,
                );
                await saveExportBlob(
                  blob,
                  `${fileTitle(doc.title)}.zip`,
                  controller.signal,
                );
              } else if (selection === "original")
                delivery = await exportOriginal(
                  doc,
                  format,
                  controller.signal,
                  originalAnnotations,
                );
              else if (selection === "translation") {
                if (format === "pdf")
                  delivery = (
                    await exportTranslatedPDF(doc, controller.signal, () => {})
                  ).delivery;
                else {
                  const blob = await api.exportTranslation(
                    doc.id,
                    bilingual ? "bilingual" : "markdown",
                    controller.signal,
                  );
                  controller.signal.throwIfAborted();
                  await saveExportBlob(
                    blob,
                    `${fileTitle(doc.title)}-${bilingual ? t("双语对照") : t("译文")}.md`,
                    controller.signal,
                  );
                }
              } else {
                const markdown = await notesFor([selection], true);
                delivery = await exportMarkdownFile(
                  markdown,
                  `${fileTitle(doc.title)}-${selection === "paperNote" ? t("论文笔记") : targetLabels()[selection]}`,
                  format === "pdf" ? "pdf" : "markdown",
                  controller.signal,
                );
              }
              if (!controller.signal.aborted) {
                report(
                  delivery === "download"
                    ? window.neoreadDesktop?.saveExportFile
                      ? "saved"
                      : "download_requested"
                    : "print_dialog_closed",
                );
                if (delivery === "download") savedCount++;
              }
            } catch (error) {
              if (exportCancelled(error, controller.signal)) {
                controller.abort();
                toast.info(
                  savedCount
                    ? t("已取消导出，已保存 {{count}} 个文件", {
                        count: savedCount,
                      })
                    : t("已取消导出"),
                );
                return;
              }
              if (controller.signal.aborted) return;
              const message =
                error instanceof Error ? error.message : t("导出失败，请重试");
              if (batch && error instanceof NothingToExport) {
                skippedCount++;
                continue;
              }
              report("failed");
              if (!batch) {
                setError(message);
                return;
              }
              failures.push(
                t("《{{title}}》{{target}}：{{message}}", {
                  title: doc.title,
                  target: bilingual ? t("双语对照") : targetLabels()[selection],
                  message,
                }),
              );
            } finally {
              if (controller.signal.aborted) report("cancelled");
            }
          }
        }
      }
      if (!controller.signal.aborted) {
        const skipped = skippedCount
          ? t("，{{count}} 项无内容已跳过", { count: skippedCount })
          : "";
        if (savedCount)
          toast.success(
            (window.neoreadDesktop?.saveExportFile
              ? t("已保存 {{count}} 个文件", { count: savedCount })
              : t("已发起 {{count}} 个文件的下载", { count: savedCount })) +
              skipped,
          );
        else if (skippedCount && !failures.length)
          toast.info(t("没有可导出的内容{{skipped}}", { skipped }));
        if (failures.length)
          setError(
            t("{{count}} 项导出失败：{{details}}", {
              count: failures.length,
              details: `${failures.slice(0, 3).join(t("；"))}${failures.length > 3 ? "…" : ""}`,
            }),
          );
        else onClose();
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {batch
              ? t("导出 {{count}} 篇文档", { count: documents.length })
              : t("导出")}
          </DialogTitle>
        </DialogHeader>
        <div
          className="flex flex-col gap-2"
          role="group"
          aria-label={t("导出内容")}
        >
          {[sourceRow, noteRow].map((row) => (
            <div
              key={row[0]}
              className={
                row.length === 2
                  ? "grid grid-cols-2 gap-2"
                  : "grid grid-cols-3 gap-2"
              }
            >
              {row.map((selection) => (
                <Toggle
                  key={selection}
                  variant="outline"
                  pressed={targets.includes(selection)}
                  disabled={!!busy}
                  onPressedChange={(pressed) =>
                    setTargets((current) =>
                      pressed
                        ? [...current, selection]
                        : current.filter((item) => item !== selection),
                    )
                  }
                  className={pressedStyle}
                >
                  {targets.includes(selection) && <Check aria-hidden="true" />}
                  {targetLabels()[selection]}
                </Toggle>
              ))}
            </div>
          ))}
        </div>
        {targets.includes("annotations") && (
          <div className="flex flex-wrap gap-x-5 gap-y-3">
            {allKinds.map((kind) => (
              <label key={kind} className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label={annotationExportKinds()[kind]}
                  checked={kinds.includes(kind)}
                  disabled={!!busy}
                  onCheckedChange={(checked) => toggle(kind, !!checked)}
                />
                {annotationExportKinds()[kind]}
              </label>
            ))}
          </div>
        )}
        {chatSelected && !batch && (
          <div
            className="max-h-[min(12rem,25dvh)] overflow-y-auto px-1 scrollbar-none"
            role="group"
            aria-label={t("选择对话")}
          >
            {sessionsError ? (
              <div className="flex items-center gap-2">
                <p role="alert" className="text-sm text-destructive">
                  {sessionsError}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSessionsError("")}
                >
                  {t("重试")}
                </Button>
              </div>
            ) : !sessions ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("正在读取会话…")}
              </p>
            ) : sessions.length ? (
              sessions.map(({ id, title }) => (
                <label
                  key={id}
                  htmlFor={`${sessionControlPrefix}-${id}`}
                  className="flex min-h-11 items-center gap-2 text-sm"
                >
                  <Checkbox
                    id={`${sessionControlPrefix}-${id}`}
                    checked={!excludedSessions.has(id)}
                    disabled={busy}
                    onCheckedChange={(checked) =>
                      setExcludedSessions((current) => {
                        const next = new Set(current);
                        if (checked) next.delete(id);
                        else next.add(id);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 truncate" title={title}>
                    {title}
                  </span>
                </label>
              ))
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                {t("暂无对话")}
              </p>
            )}
          </div>
        )}
        <Separator />
        <div
          className={`grid gap-2 ${formatOptions.length > 3 ? "grid-cols-2" : "grid-cols-3"}`}
          role="group"
          aria-label={t("导出格式")}
        >
          {formatOptions.map((format) => (
            <Toggle
              key={format}
              variant="outline"
              pressed={formats.includes(format)}
              disabled={
                !!busy || (format === "epub" && !targets.includes("original"))
              }
              onPressedChange={(pressed) =>
                setFormats((current) =>
                  pressed
                    ? [...current, format]
                    : current.filter((item) => item !== format),
                )
              }
              className={pressedStyle}
            >
              {formats.includes(format) && <Check aria-hidden="true" />}
              {formatLabels()[format]}
            </Toggle>
          ))}
        </div>
        {targets.includes("original") &&
          targets.includes("translation") &&
          formats.includes("markdown") && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={combineMarkdown}
                disabled={busy}
                onCheckedChange={(checked) => setCombineMarkdown(!!checked)}
              />
              {t("原文和译文合为一份双语对照 Markdown")}
            </label>
          )}
        {targets.includes("original") &&
          formats.includes("pdf") &&
          documents.some((d) => d.type === "pdf") && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={originalAnnotations}
                disabled={!!busy}
                onCheckedChange={(checked) => setOriginalAnnotations(!!checked)}
              />
              {t("原文 PDF 包含批注")}
            </label>
          )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {noteTargets.length > 0 && !batch && (
          <Button
            variant="outline"
            className="w-full"
            disabled={busy || annotationsUnavailable || chatUnavailable}
            onClick={() => void save("copy")}
          >
            {t("复制 Markdown")}
          </Button>
        )}
        <Button
          className="h-10 w-full gap-2 rounded-full"
          disabled={
            busy ||
            !plan.length ||
            !targets.length ||
            annotationsUnavailable ||
            chatUnavailable
          }
          onClick={() => void save("download")}
        >
          {busy ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Download className="size-4" />
          )}
          {t("导出")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
