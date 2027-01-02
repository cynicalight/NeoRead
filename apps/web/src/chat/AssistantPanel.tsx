import { LibraryResourceScope } from "./LibraryResourceLinks";
import { withEarlierResources } from "./citations";
import { ToolActivities } from "./ToolActivities";
import { ToolApprovalCard } from "./ToolApprovalCard";
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ArrowDown, BookOpen, CircleAlert, LoaderCircle, Quote } from "lucide-react";
import { ProviderGlyph } from "../ProviderIdentity";
import type {
  ChatRun,
  ChatRunInstruction,
  Message,
  ToolActivity,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import {
  Trace,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@neoread/ui/components/trace";
import {
  ChatSession,
  chatRetryAction,
  type ChatSnapshot,
  type PendingAnswer,
} from "./chat-session";
import { AnswerActions } from "./AnswerActions";
import { StatusAction } from "../StatusAction";
import { splitSteeredOutput } from "./instruction-positions";
import { t } from "../i18n";
import { useReaderStore } from "../store";
const MessageMarkdown = lazy(() =>
  import("./MessageMarkdown").then((module) => ({
    default: module.MessageMarkdown,
  })),
);
import { useChatScroll } from "./useChatScroll";
import {
  extractAssistantSelectionWithAnchor,
  type AssistantSelectionMatch,
} from "./answer-selection";
import { AnswerQuoteContext } from "./answer-quote-context";
import { SelectionToolbar } from "../SelectionToolbar";
import { ChatRail } from "./rail/ChatRail";
export type ChatRow = {
  key: string;
  message?: Message;
  pending?: PendingAnswer;
  run?: ChatRun;
  stoppedOutput?: ChatRun["stoppedOutput"];
};
function hasAnswerRow(answer: PendingAnswer) {
  return (
    answer.phase !== "cancelled" ||
    !!(
      answer.content ||
      answer.draft ||
      answer.reasoning?.trim() ||
      answer.tools?.length ||
      answer.workTimeline?.length ||
      answer.fallback
    )
  );
}

function isSettled(
  run: ChatRun | undefined,
): run is ChatRun & { finishedAt: string } {
  return (
    !!run?.finishedAt &&
    (run.status === "completed" || run.status === "cancelled")
  );
}

function UserMessageBubble({
  content,
  createdAt,
  children,
}: {
  content: string;
  createdAt?: string;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="chat-user-bubble">
        {children}
        <div className="chat-question">{content}</div>
      </div>
      <AnswerActions
        userMessage
        content={content}
        timestamp={createdAt ? new Date(createdAt) : undefined}
      />
    </>
  );
}

function InstructionBubble({
  instruction,
}: {
  instruction: ChatRunInstruction;
}) {
  return (
    <div className="chat-message user">
      <UserMessageBubble
        content={instruction.text}
        createdAt={instruction.createdAt}
      />
    </div>
  );
}

export function chatRows(state: ChatSnapshot): ChatRow[] {
  const { pending } = state;
  const rows: ChatRow[] = state.messages.map((message) => ({
    key: state.messageKeys[message.id] || message.id,
    message,
    pending: pending?.savedId === message.id ? pending : undefined,
  }));
  const attempts = new Map<string, PendingAnswer>();
  for (const answer of state.archived) {
    attempts.set(`${answer.key}-user`, answer);
    if (!hasAnswerRow(answer)) continue;
    const userIndex = rows.findIndex((row) => row.key === `${answer.key}-user`);
    rows.splice(userIndex < 0 ? rows.length : userIndex + 1, 0, {
      key: answer.key,
      pending: answer,
    });
  }
  if (pending) attempts.set(`${pending.key}-user`, pending);
  if (pending && !pending.savedId) {
    if (!rows.some((row) => row.key === `${pending.key}-user`))
      rows.push({
        key: `${pending.key}-user`,
        message: {
          id: `${pending.key}-user`,
          documentId: pending.input.focusedDocumentId ?? "",
          libraries: pending.input.libraries,
          documentIds: pending.input.documentIds,
          role: "user",
          content: pending.input.prompt,
          skill: pending.input.skill,
          context: pending.input.context,
          readingLocation: pending.input.readingLocation,
          references: pending.input.references,
          attachments: pending.input.attachments,
          createdAt: pending.sentAt ?? "",
        },
      });
    if (hasAnswerRow(pending)) rows.push({ key: pending.key, pending });
  }
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.message?.role !== "user") continue;
    const attempt = attempts.get(row.key);
    const recordedRun = row.message.chatRun;
    const run =
      attempt && attempt.phase !== "cancelled"
        ? attempt.run
        : (attempt?.run ?? recordedRun);
    if (!run) continue;
    row.run = run;
    const next = rows[index + 1];
    if (next && next.message?.role !== "user") next.run = run;
    else {
      const stoppedOutput =
        run.status === "cancelled" && run.id === recordedRun?.id
          ? recordedRun.stoppedOutput
          : undefined;
      // A settled run without output or instructions has nothing to show.
      if (stoppedOutput || run.instructions?.length)
        rows.splice(index + 1, 0, {
          key: `${row.key}-settled`,
          run,
          stoppedOutput,
        });
    }
  }
  return rows;
}
export function AssistantPanel({
  session,
  empty,
  extras,
  references,
  onRegenerate,
  regenerateDisabled = false,
  answerAnnotation,
  onSelectAnswer,
  renderAnswer = (_message, content) => content,
  renderPendingAnswer = (_answer, content) => content,
}: {
  session: ChatSession;
  empty: ReactNode;
  extras: (message: Message) => ReactNode;
  references: (message: Message) => ReactNode;
  onRegenerate: () => void;
  regenerateDisabled?: boolean;
  /** Offers to save a saved answer and its question as a note, when the question allows it. */
  answerAnnotation?: (
    question: Message,
    answer: { id: string; content: string },
  ) => { saved: boolean; busy?: boolean; onClick: () => void } | undefined;
  /** Syncs highlighted assistant answer prose or quoted diagrams to the composer. */
  onSelectAnswer?: (text: string | null, focus?: boolean) => void;
  renderAnswer?: (message: Message, content: ReactNode) => ReactNode;
  /**
   * Wraps the current unsaved answer from its first render until it is saved,
   * so the streaming renderer never remounts when read sources arrive.
   */
  renderPendingAnswer?: (
    answer: PendingAnswer,
    content: ReactNode,
  ) => ReactNode;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const showUsage = useReaderStore((s) => s.theme.showAgentTokenUsage === true);
  const onSelectAnswerRef = useRef(onSelectAnswer);
  onSelectAnswerRef.current = onSelectAnswer;
  const hasSelectAnswer = !!onSelectAnswer;
  const quoteAnswerBlock = useCallback(
    (quote: string) => onSelectAnswerRef.current?.(quote, true),
    [],
  );
  const answerQuoteAction = hasSelectAnswer ? quoteAnswerBlock : undefined;
  const threadRef = useRef<HTMLDivElement>(null);
  const [answerSelection, setAnswerSelection] =
    useState<AssistantSelectionMatch | null>(null);
  const scroll = useChatScroll(state.pending?.key, session);
  useEffect(() => {
    const container = scroll.contentRef.current;
    const viewport = scroll.viewportRef.current;
    if (!container || !hasSelectAnswer) {
      setAnswerSelection(null);
      return;
    }
    let dragging = false;
    let frame = 0;
    const syncSelection = () => {
      const match = extractAssistantSelectionWithAnchor(
        container,
        window.getSelection(),
      );
      if (!match) {
        setAnswerSelection(null);
        return;
      }
      if (viewport) {
        const box = viewport.getBoundingClientRect();
        if (
          box.height > 0 &&
          (match.anchor.bottom < box.top || match.anchor.top > box.bottom)
        ) {
          setAnswerSelection(null);
          return;
        }
      }
      setAnswerSelection(match);
    };
    const scheduleSync = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!dragging) syncSelection();
      });
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".selection-bar")) return;
      dragging = true;
      setAnswerSelection(null);
    };
    const onPointerUp = () => {
      if (!dragging) return;
      dragging = false;
      syncSelection();
      scheduleSync();
    };
    const onSelectionChange = () => {
      if (!dragging) scheduleSync();
    };
    const onDoubleClick = () => {
      dragging = false;
      syncSelection();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey) syncSelection();
    };
    const onScroll = () => {
      if (!dragging) scheduleSync();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("mouseup", onPointerUp);
    document.addEventListener("selectionchange", onSelectionChange);
    container.addEventListener("dblclick", onDoubleClick);
    container.addEventListener("keyup", onKeyUp);
    viewport?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("mouseup", onPointerUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      container.removeEventListener("dblclick", onDoubleClick);
      container.removeEventListener("keyup", onKeyUp);
      viewport?.removeEventListener("scroll", onScroll);
    };
  }, [scroll.contentRef, scroll.viewportRef, hasSelectAnswer]);
  const rows = chatRows(state);
  const pending = state.pending;
  const retryAction = chatRetryAction(state);
  const regenerable = retryAction === "regenerate";
  const retryLabel =
    retryAction && retryAction !== "regenerate"
      ? {
          reload: t("重新加载"),
          sync: t("恢复回答"),
          continue: t("继续"),
          reconnect: t("重新连接"),
        }[retryAction]
      : undefined;
  const retry = () => {
    if (!retryAction || retryAction === "regenerate") return;
    if (retryAction === "continue") void session.continueRun();
    else if (retryAction === "reconnect") void session.reconnect();
    else void session.retrySync();
  };
  // The pending answer's notice carries the recovery action as an icon at its end.
  const noticeRetry =
    !!retryLabel &&
    retryAction !== "reload" &&
    !!pending?.notice &&
    !pending.activity;
  // Rows render in order, so each answer also sees earlier turns' resources.
  let resourceTools: ToolActivity[] = [];
  // The question an answer row replies to: the nearest earlier user row.
  let question: Message | undefined;
  return (
    <div className="chat-thread" ref={threadRef}>
      <ScrollArea className="chat-scroll" viewportRef={scroll.viewportRef}>
        <div className="chat-messages" ref={scroll.contentRef}>
          {session.sessionId && !state.loaded && (
            <p className="chat-status">
              {state.loadError || t("正在加载对话…")}
            </p>
          )}
          {!state.messages.length && !pending && (state.loaded || !session.sessionId) && empty}
          {rows.map((row) => {
            const { key, message, pending: answer, run, stoppedOutput } = row;
            const assistant =
              !message || answer || message.role === "assistant";
            if (message?.role === "user") question = message;
            const saved = message?.content ?? stoppedOutput?.content ?? "";
            const fullContent = answer
              ? answer.content + (answer.draft ?? "")
              : saved;
            const canRegenerate = answer === pending && regenerable;
            const notice = answer?.notice;
            const status =
              answer?.errorKind === "content_policy" &&
              answer.error &&
              notice?.includes(answer.error) ? (
                <span className="inline-flex items-start gap-1.5 font-medium text-destructive">
                  <CircleAlert
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{notice}</span>
                </span>
              ) : (
                notice
              );
            const showAnswerActions =
              assistant &&
              !stoppedOutput &&
              (!!fullContent || (answer && canRegenerate));
            // Reasoning of only line breaks has nothing to show.
            const fullReasoning =
              answer?.reasoning ??
              message?.reasoning ??
              stoppedOutput?.reasoning ??
              "";
            const allTools =
              answer?.tools ?? message?.tools ?? stoppedOutput?.tools;
            resourceTools = withEarlierResources(resourceTools, allTools);
            let timeline =
              answer?.workTimeline?.filter((part) => part.kind !== "draft") ??
              message?.workTimeline ??
              stoppedOutput?.workTimeline;
            if (
              stoppedOutput &&
              timeline &&
              fullReasoning.trim() &&
              !timeline.some(
                (part) => part.kind === "reasoning" && part.text.trim(),
              )
            )
              timeline = [
                { kind: "reasoning", text: fullReasoning },
                ...timeline,
              ];
            const positions = run && state.instructionPositions?.[run.id];
            const instructions =
              assistant && run?.instructions?.length
                ? run.instructions.filter(
                    (item) =>
                      answer?.phase !== "generating" || positions?.has(item.id),
                  )
                : undefined;
            const sections = instructions?.length
              ? splitSteeredOutput(
                  {
                    content: answer?.content ?? saved,
                    draft: answer?.draft ?? "",
                    reasoning: fullReasoning,
                    tools: allTools,
                    timeline,
                  },
                  instructions,
                  positions,
                )
              : undefined;
            const tail = sections?.tail;
            const content = tail ? tail.content + tail.draft : fullContent;
            const reasoning = (tail?.reasoning ?? fullReasoning).trim();
            const tools = tail ? tail.tools : allTools;
            if (tail) timeline = tail.timeline;
            const approvals = answer === pending ? answer?.approvals : undefined;
            const waiting =
              answer?.phase === "generating" &&
              !content &&
              !reasoning &&
              !timeline?.some(
                (part) => part.kind === "reasoning" && !!part.text.trim(),
              ) &&
              !tools?.some((tool) => tool.status === "running");
            const showNotice =
              !!answer?.notice &&
              !waiting &&
              !answer.activity &&
              !canRegenerate;
            // Every answer shows when it finished beside its copy button: a
            // settled run's finish time, otherwise the saved answer's time.
            const finishedAt = isSettled(run)
              ? run.finishedAt
              : message?.createdAt;
            const timestamp = finishedAt ? new Date(finishedAt) : undefined;
            const markdown = (text: string) => (
              <Suspense
                fallback={<div style={{ whiteSpace: "pre-wrap" }}>{text}</div>}
              >
                <LibraryResourceScope tools={resourceTools}>
                  <MessageMarkdown
                    content={text}
                    generating={answer?.phase === "generating"}
                  />
                </LibraryResourceScope>
              </Suspense>
            );
            const messageRow = (
              <div
                data-message-id={message?.id}
                data-prompt-key={message?.role === "user" ? key : undefined}
                className={`chat-message ${assistant ? "assistant" : "user"}`}
              >
                <ToolActivities
                  tools={tools}
                  sources={message?.webSources}
                  timeline={timeline}
                  thinking={
                    assistant && !timeline && reasoning
                      ? {
                          text: reasoning,
                          active: answer?.phase === "generating" && !content,
                          incomplete:
                            !!stoppedOutput ||
                            (!!answer &&
                              [
                                "incomplete",
                                "unconfirmed",
                                "cancelled",
                              ].includes(answer.phase)),
                        }
                      : undefined
                  }
                />
                {!approvals?.length && (waiting || answer?.activity) && (
                  <Trace className="mb-2" role="status">
                    <TraceLine status="running">
                      <TraceIcon>
                        {answer.activity ? (
                          <BookOpen size={16} strokeWidth={1.5} />
                        ) : answer.fallback ||
                          !["codex", "claude", "kimi", "api"].includes(
                            answer.input.provider,
                          ) ? (
                          <LoaderCircle
                            size={16}
                            className="motion-safe:animate-spin"
                          />
                        ) : (
                          <ProviderGlyph
                            provider={answer.input.provider}
                            size={16}
                          />
                        )}
                      </TraceIcon>
                      <TraceTitle title={answer.notice}>
                        {answer.notice || t("正在等待回答…")}
                      </TraceTitle>
                    </TraceLine>
                  </Trace>
                )}
                {assistant ? (
                  <AnswerQuoteContext.Provider value={answerQuoteAction}>
                    {message ? (
                      <div className="chat-answer-body">
                        {renderAnswer(message, markdown(content))}
                      </div>
                    ) : answer && answer === pending ? (
                      <div className="chat-answer-body">
                        {renderPendingAnswer(answer, markdown(content))}
                      </div>
                    ) : answer || (stoppedOutput && content) ? (
                      <div className="chat-answer-body">{markdown(content)}</div>
                    ) : null}
                  </AnswerQuoteContext.Provider>
                ) : (
                  <UserMessageBubble
                    content={content}
                    createdAt={message.createdAt}
                  >
                    {references(message)}
                    {message.skill && (
                      <Badge
                        variant="secondary"
                        className="mb-1 max-w-full bg-background"
                      >
                        <span className="truncate">/{message.skill}</span>
                      </Badge>
                    )}
                  </UserMessageBubble>
                )}
                {answer?.fallback && (
                  <p className="chat-status">{answer.fallback}</p>
                )}
                {approvals?.map((approval) => (
                  <ToolApprovalCard
                    key={approval.request.id}
                    session={session}
                    approval={approval}
                  />
                ))}
                {!approvals?.length && showNotice && (
                  <p className="chat-status">
                    <span role="status">{status}</span>
                    {noticeRetry && answer === pending && (
                      <StatusAction
                        label={retryLabel}
                        disabled={state.busy}
                        onClick={retry}
                      />
                    )}
                  </p>
                )}
                {showAnswerActions && (
                  <AnswerActions
                    content={fullContent}
                    timestamp={timestamp}
                    usage={showUsage ? message?.usage : undefined}
                    onRegenerate={
                      answer && canRegenerate ? onRegenerate : undefined
                    }
                    regenerateDisabled={state.busy || regenerateDisabled}
                    status={canRegenerate ? status : undefined}
                    annotation={
                      question &&
                      message?.role === "assistant" &&
                      question.documentId === message.documentId &&
                      answer?.phase !== "generating" &&
                      fullContent.trim()
                        ? answerAnnotation?.(question, {
                            id: message.id,
                            content: fullContent,
                          })
                        : undefined
                    }
                  />
                )}
                {message && extras(message)}
              </div>
            );
            return (
              <Fragment key={key}>
                {sections?.pieces.map((piece) => {
                  const { instruction } = piece;
                  const text = piece.content + piece.draft;
                  const reasoning = piece.reasoning.trim();
                  return (
                    <Fragment key={instruction.id}>
                      {text.trim() ||
                      reasoning ||
                      piece.timeline?.length ||
                      piece.tools?.length ? (
                        <div className="chat-message assistant">
                          <ToolActivities
                            tools={piece.tools}
                            timeline={piece.timeline}
                            thinking={
                              !piece.timeline && reasoning
                                ? { text: reasoning, active: false }
                                : undefined
                            }
                          />
                          {text.trim() && (
                            <AnswerQuoteContext.Provider
                              value={answerQuoteAction}
                            >
                              <div className="chat-answer-body">
                                {message
                                  ? renderAnswer(message, markdown(text))
                                  : answer && answer === pending
                                    ? renderPendingAnswer(
                                        answer,
                                        markdown(text),
                                      )
                                    : markdown(text)}
                              </div>
                            </AnswerQuoteContext.Provider>
                          )}
                        </div>
                      ) : null}
                      <InstructionBubble instruction={instruction} />
                    </Fragment>
                  );
                })}
                {messageRow}
                {message?.role === "user" &&
                  message.appliedInstructions?.map((instruction) => (
                    <InstructionBubble
                      key={instruction.id}
                      instruction={instruction}
                    />
                  ))}
              </Fragment>
            );
          })}
          {retryLabel && !noticeRetry && (
            <Button
              variant="ghost"
              size="sm"
              disabled={state.busy}
              onClick={retry}
            >
              {retryLabel}
            </Button>
          )}
        </div>
      </ScrollArea>
      <ChatRail
        key={session.sessionId}
        rows={rows}
        scroll={scroll}
      />
      {answerSelection && hasSelectAnswer && (
        <SelectionToolbar
          anchor={answerSelection.anchor}
          pane={threadRef}
          label={t("选中回答操作")}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("加入对话")}
            title={t("加入对话")}
            onClick={() => {
              const quoted = answerSelection.text;
              setAnswerSelection(null);
              window.getSelection()?.removeAllRanges();
              onSelectAnswerRef.current?.(quoted, true);
            }}
          >
            <Quote aria-hidden="true" />
          </Button>
        </SelectionToolbar>
      )}
      {!scroll.following && (
        <Button
          className="chat-follow"
          variant="outline"
          size="icon"
          aria-label={t("回到底部")}
          title={t("回到底部")}
          onClick={scroll.bottom}
        >
          <ArrowDown aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
