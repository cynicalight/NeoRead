import { lazy, Suspense, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { BookOpen, CalendarClock, X } from "lucide-react";
import { api, blockImageURL } from "@neoread/api";
import type {
  DocumentLocation, ImageAttachment, Message, ReaderAdapter, TOCItem, ToolActivity,
  WorkbenchArtifact, WorkbenchAutomationRun, WorkbenchFolderPlan,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import { toast } from "sonner";
import { t } from "../i18n";
import { openChatDocument, refreshLibrary, refreshTrash, useReaderStore } from "../store";
import { ImagePreview, imageLabel } from "../ImagePreview";
import { referenceLabel } from "../references";
import { LiveSourceReferences, SourceReferences } from "../SourceReferences";
import { ArtifactLink, DeliveryError } from "../workbench/WorkbenchArtifacts";
import { WorkbenchFolderReview } from "../workbench/WorkbenchFolderReview";
import { automationRunStatus, type useWorkbenchArtifacts, type useWorkbenchSessionRuns } from "../workbench/workbench-delivery";
import { insertIntoPaperNote } from "../paper-note-insert";
import { AssistantPanel } from "./AssistantPanel";
import { formatAnswerForPaperNote } from "./answer-to-note";
import { ChatFileList } from "./ChatFiles";
import { LibraryResourceScope } from "./LibraryResourceLinks";
import { LibraryResourceSession } from "./citations";
import type { ChatSnapshot } from "./chat-session";

const MessageMarkdown = lazy(() =>
  import("./MessageMarkdown").then(({ MessageMarkdown }) => ({
    default: MessageMarkdown,
  })),
);

type ReportApproval =
  | { pending: true }
  | { snapshot: WorkbenchArtifact }
  | { error: string };
type FolderApproval =
  | { pending: true }
  | { plan: WorkbenchFolderPlan; error?: string }
  | { error: string };
export function ChatFigures({ documentId, items, onPreview, onRemove }: {
  documentId: string;
  items: ImageAttachment[];
  onPreview: (image: ImageAttachment) => void;
  onRemove?: (id: string) => void;
}) {
  return (
    <div className="image-attachments">
      {items.map((image) => (
        <div key={image.id} className="image-attachment">
          <Button
            className="attachment-preview"
            variant="ghost"
            aria-label={t("查看附件：{{name}}", { name: imageLabel(image) })}
            onClick={() => onPreview(image)}
          >
            <img
              src={blockImageURL(documentId, image.id)}
              alt={imageLabel(image)}
            />
            <span>{imageLabel(image)}</span>
          </Button>
          {onRemove && (
            <Button
              className="attachment-remove"
              variant="ghost"
              size="icon-xs"
              aria-label={t("移除附件：{{name}}", { name: imageLabel(image) })}
              onClick={() => onRemove(image.id)}
            >
              <X />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

type PanelProps = ComponentProps<typeof AssistantPanel>;

type ReaderNavigation = {
  documentId: string;
  toc: TOCItem[];
  adapter?: ReaderAdapter;
  onNavigate: (location: DocumentLocation, text: string) => Promise<void>;
};

export function ChatView({
  session, chat, busy, reader, empty, answerAnnotation, onOpenPaperNote, onRegenerate, regenerateDisabled,
  artifacts, sessionRuns, onOpenArtifact, onOpenRun,
}: Pick<PanelProps, "session" | "answerAnnotation" | "onRegenerate" | "regenerateDisabled"> & {
  empty?: ReactNode;
  chat: ChatSnapshot;
  busy: boolean;
  reader?: ReaderNavigation;
  onOpenPaperNote?: () => void;
  artifacts: ReturnType<typeof useWorkbenchArtifacts>;
  sessionRuns: ReturnType<typeof useWorkbenchSessionRuns>;
  onOpenArtifact: (id: string) => void;
  onOpenRun: (run: WorkbenchAutomationRun) => void;
}) {
  const documents = useReaderStore((state) => state.documents);
  const [preview, setPreview] = useState<{ id: string; image: ImageAttachment }>();
  const threadArtifacts = useMemo(() => artifacts.data?.filter((item) => item.sessionId === session.sessionId), [artifacts.data, session]);
  const approvalLocks = useRef(new Set<string>());
  const [reportApprovals, setReportApprovals] = useState<Partial<Record<string, ReportApproval>>>({});
  const folderApprovalLocks = useRef(new Set<string>());
  const [folderApprovals, setFolderApprovals] = useState<Partial<Record<string, FolderApproval>>>({});
  const noteInsertLocks = useRef(new Set<string>());
  const [savingNoteIds, setSavingNoteIds] = useState<Set<string>>(() => new Set());
  const latestDraftId = useMemo(() => {
    for (let index = chat.messages.length - 1; index >= 0; index--) {
      const message = chat.messages[index];
      if (message?.role === "assistant" && message.workbenchReportDraft) return message.id;
    }
  }, [chat.messages]);
  const approveReport = async (messageId: string) => {
    if (!session.sessionId || busy || session.getSnapshot().busy ||
      messageId !== latestDraftId || approvalLocks.current.has(messageId)) return;
    approvalLocks.current.add(messageId);
    const update = (approval: ReportApproval) =>
      setReportApprovals((previous) => ({ ...previous, [messageId]: approval }));
    update({ pending: true });
    try {
      update({ snapshot: await api.saveWorkbenchArtifact(session.sessionId, messageId) });
      artifacts.refresh();
    } catch (error) {
      approvalLocks.current.delete(messageId);
      update({ error: error instanceof Error ? error.message : t("操作失败，请重试。") });
    }
  };
  const applyFolderPlan = async (messageId: string) => {
    if (
      !session.sessionId || busy ||
      folderApprovalLocks.current.has(messageId)
    ) return;
    const snapshot = session.getSnapshot();
    const plan = snapshot.messages.find(
      (message) => message.id === messageId && message.role === "assistant",
    )?.workbenchFolderPlan;
    if (snapshot.busy || !plan || plan.appliedAt) return;

    folderApprovalLocks.current.add(messageId);
    const update = (approval: FolderApproval) =>
      setFolderApprovals((previous) => ({ ...previous, [messageId]: approval }));
    update({ pending: true });
    let applied: WorkbenchFolderPlan;
    try {
      applied = await api.applyWorkbenchFolderPlan(session.sessionId, messageId);
    } catch (error) {
      folderApprovalLocks.current.delete(messageId);
      update({ error: error instanceof Error ? error.message : t("操作失败，请重试。") });
      return;
    }
    update({ plan: applied });
    try {
      await Promise.all([
        refreshLibrary(),
        applied.trashPapers?.length ? refreshTrash() : undefined,
        api.libraryPreferences().then((preferences) => {
          const library = applied.library;
          const saved = preferences[library];
          const folders = applied.deleteFolders?.length
            ? {
                pinned: saved?.pinned,
                hidden: saved?.hidden,
                collapsed: saved?.collapsed,
                colorCategories: saved?.colorCategories,
              }
            : undefined;
          useReaderStore.setState((state) => ({
            libraryPreferences: {
              ...state.libraryPreferences,
              [library]: {
                ...state.libraryPreferences[library],
                categories: saved?.categories,
                ...folders,
              },
            },
          }));
        }),
      ]);
    } catch {
      update({ plan: applied, error: t("变更已应用，但未能刷新书库显示。") });
    }
  };
  const messageRuns = useMemo(() => {
    const userRuns = new Map<string, WorkbenchAutomationRun>();
    for (const run of sessionRuns.data ?? []) {
      if (run.userMessageId) userRuns.set(run.userMessageId, run);
    }
    const results = new Map<string, WorkbenchAutomationRun>();
    let run: WorkbenchAutomationRun | undefined;
    for (const message of chat.messages) {
      if (message.role === "user") run = userRuns.get(message.id);
      if (run) results.set(message.id, run);
    }
    return results;
  }, [chat.messages, sessionRuns.data]);
  // The origin is part of each turn. The current draft and the tab showing
  // this conversation may both refer to completely different documents.
  const navigation = (documentId: string) => {
    if (reader?.documentId === documentId) return reader;
    return {
      external: true, toc: [],
      onNavigate: (location: DocumentLocation, text: string) =>
        openChatDocument(documentId, session.sessionId, location, text),
    };
  };
  const appendAnswerToPaperNote = async (
    message: Message,
    tools: ToolActivity[],
    targetId: string,
    targetTitle?: string,
  ) => {
    if (noteInsertLocks.current.has(message.id)) return false;
    const isCurrentReaderDoc = reader?.documentId === targetId;
    const markdown = formatAnswerForPaperNote(message, {
      targetDocumentId: targetId,
      toc: isCurrentReaderDoc ? reader?.toc : undefined,
      tools,
    });
    if (!markdown) return false;
    noteInsertLocks.current.add(message.id);
    setSavingNoteIds((prev) => new Set(prev).add(message.id));
    try {
      const where = await insertIntoPaperNote(targetId, markdown);
      if (isCurrentReaderDoc) {
        toast.success(
          where === "caret" ? t("已写入笔记") : t("已写入笔记末尾"),
          {
            id: "neoread-answer-note",
            action: onOpenPaperNote
              ? { label: t("查看笔记"), onClick: onOpenPaperNote }
              : undefined,
          },
        );
      } else {
        toast.success(
          targetTitle
            ? t("已写入《{{title}}》笔记", { title: targetTitle })
            : t("已写入笔记末尾"),
          {
            id: "neoread-answer-note",
            action: {
              label: t("打开文档"),
              onClick: () => {
                void openChatDocument(targetId, session.sessionId).catch(
                  (error: unknown) =>
                    toast.error(
                      error instanceof Error ? error.message : String(error),
                    ),
                );
              },
            },
          },
        );
      }
      return true;
    } catch (error) {
      toast.error(t("写入笔记失败"), {
        description: error instanceof Error ? error.message : undefined,
      });
      return false;
    } finally {
      noteInsertLocks.current.delete(message.id);
      setSavingNoteIds((prev) => {
        const next = new Set(prev);
        next.delete(message.id);
        return next;
      });
    }
  };
  const answerPaperNote = (message: Message, tools: ToolActivity[]) => {
    const targetId = message.documentId || reader?.documentId || "";
    if (!targetId) return undefined;
    const targetDoc = documents.find((doc) => doc.id === targetId);
    const isCurrentReaderDoc = reader?.documentId === targetId;
    if (!targetDoc && !isCurrentReaderDoc) return undefined;
    return {
      busy: savingNoteIds.has(message.id),
      label:
        !isCurrentReaderDoc && targetDoc?.title
          ? t("写入《{{title}}》笔记", { title: targetDoc.title })
          : t("写入笔记"),
      onClick: () =>
        appendAnswerToPaperNote(message, tools, targetId, targetDoc?.title),
    };
  };
  return (
    <LibraryResourceSession value={session.sessionId}>
      <AssistantPanel
        session={session}
        empty={empty}
        answerAnnotation={answerAnnotation}
        answerPaperNote={answerPaperNote}
        onRegenerate={onRegenerate}
        regenerateDisabled={regenerateDisabled}
        renderAnswer={(message, content) => message.documentId ? (
          <SourceReferences message={message} {...navigation(message.documentId)}>
            {content}
          </SourceReferences>
        ) : content}
        renderPendingAnswer={(answer, content) => {
          const id = answer.input.focusedDocumentId;
          return id ? (
            <LiveSourceReferences {...navigation(id)} documentId={id} sessionId={session.sessionId} sources={answer.readSources}>
              {content}
            </LiveSourceReferences>
          ) : content;
        }}
        extras={(message) => {
          const figures = message.attachments?.filter((item) => !item.id.startsWith("local-"));
          return (
            <>
              {message.documentId && !!figures?.length && (
                <ChatFigures documentId={message.documentId} items={figures}
                  onPreview={(image) => setPreview({ id: message.documentId, image })} />
              )}
              <WorkbenchTurnExtras
                message={message}
                latestDraft={message.id === latestDraftId}
                approval={reportApprovals[message.id]}
                folderApproval={folderApprovals[message.id]}
                busy={busy}
                run={messageRuns.get(message.id)}
                artifacts={threadArtifacts}
                onApprove={() => void approveReport(message.id)}
                onApplyFolderPlan={() => void applyFolderPlan(message.id)}
                onOpenArtifact={onOpenArtifact}
                onOpenRun={onOpenRun}
              />
            </>
          );
        }}
        references={(message) => {
          const id = message.documentId;
          const source = navigation(id);
          const place = message.readingLocation;
          const title = id && documents.find((doc) => doc.id === id)?.title;
          return (
            <>
              <ChatFileList items={message.attachments} />
              {id && (
                <Button size="xs" variant="ghost" className="chat-reading-location max-w-full" title={t("提问时的阅读位置")}
                  onClick={() => {
                    const jump = place && reader?.documentId === id
                      ? reader.onNavigate(place, "")
                      : openChatDocument(id, session.sessionId, place);
                    void jump.catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
                  }}>
                  <BookOpen size={12} aria-hidden="true" />
                  <span className="truncate">{title || t("已移除文档")}</span>
                  {place && <span className="truncate">{referenceLabel(place, source.toc)}</span>}
                </Button>
              )}
              {id && <SourceReferences message={message} {...source} />}
            </>
          );
        }}
      />
      {preview && (
        <ImagePreview key={preview.image.id} title={imageLabel(preview.image)}
          alt={preview.image.caption || imageLabel(preview.image)} src={blockImageURL(preview.id, preview.image.id)}
          onClose={() => setPreview(undefined)} />
      )}
    </LibraryResourceSession>
  );
}

function WorkbenchTurnExtras({
  message, latestDraft, approval, folderApproval, busy, run, artifacts, onApprove, onApplyFolderPlan, onOpenArtifact, onOpenRun,
}: {
  message: Message;
  latestDraft: boolean;
  approval?: ReportApproval;
  folderApproval?: FolderApproval;
  busy: boolean;
  run?: WorkbenchAutomationRun;
  artifacts?: WorkbenchArtifact[];
  onApprove: () => void;
  onApplyFolderPlan: () => void;
  onOpenArtifact: (id: string) => void;
  onOpenRun: (run: WorkbenchAutomationRun) => void;
}) {
  if (message.role === "user") return run && <Button variant="ghost" size="xs" className="mt-1" onClick={() => onOpenRun(run)}><CalendarClock />{t("自动化运行")} · {automationRunStatus()[run.status]}</Button>;
  const items = artifacts?.filter((item) =>
    item.messageId === message.id || (!item.messageId && run?.chatRunId && item.chatRunId === run.chatRunId),
  ) ?? [];
  const snapshot = approval && "snapshot" in approval ? approval.snapshot : undefined;
  if (snapshot && !items.some((item) => item.id === snapshot.id)) items.push(snapshot);
  const draft = message.workbenchReportDraft;
  const folderPlan = folderApproval && "plan" in folderApproval
    ? folderApproval.plan
    : message.workbenchFolderPlan;
  const saved = (!artifacts && !!draft?.published) || items.some((item) => item.kind === "markdown");
  if (!draft && !folderPlan && !items.length) return null;
  return (
    <>
      {folderPlan && (
        <WorkbenchFolderReview
          plan={folderPlan}
          busy={busy}
          pending={!!folderApproval && "pending" in folderApproval}
          error={folderApproval && "error" in folderApproval ? folderApproval.error : undefined}
          onApply={onApplyFolderPlan}
        />
      )}
      {draft && (
        <WorkbenchReportReview
          draft={draft}
          saved={saved}
          latest={latestDraft}
          busy={busy}
          approval={approval}
          onApprove={onApprove}
        />
      )}
      {items.length > 0 && (
        <div className="mt-2 grid justify-items-start gap-1">
          {items.map((item) => <ArtifactLink key={item.id} item={item} onOpen={onOpenArtifact} />)}
        </div>
      )}
    </>
  );
}

function WorkbenchReportReview({
  draft, saved, latest, busy, approval, onApprove,
}: {
  draft: NonNullable<Message["workbenchReportDraft"]>;
  saved: boolean;
  latest: boolean;
  busy: boolean;
  approval?: ReportApproval;
  onApprove: () => void;
}) {
  const titleId = useId();
  const pending = approval && "pending" in approval;
  const error = approval && "error" in approval ? approval.error : undefined;
  return (
    <section className="workbench-report-review" aria-labelledby={titleId}>
      <header>
        <Badge variant="secondary">{saved ? t("已保存报告") : latest ? t("报告草稿") : t("旧版报告草稿")}</Badge>
        <h3 id={titleId}>{draft.title}</h3>
      </header>
      <Suspense fallback={<div className="whitespace-pre-wrap break-words">{draft.content}</div>}>
        <LibraryResourceScope resources={draft.resources}>
          <MessageMarkdown content={draft.content} animated={false} />
        </LibraryResourceScope>
      </Suspense>
      {latest && !saved && (
        <footer>
          <p>{t("可在下方输入修改意见。")}</p>
          <Button className="justify-self-start" size="sm" disabled={busy || pending} onClick={onApprove}>
            {pending ? t("正在保存…") : t("确认保存")}
          </Button>
          {error && <DeliveryError error={error} />}
        </footer>
      )}
    </section>
  );
}
