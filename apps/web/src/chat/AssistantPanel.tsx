import {
  LibraryResourceScope,
  withEarlierResources,
} from "./LibraryResourceLinks";
import { ToolActivities } from "./ToolActivities";
import {
  Fragment,
  lazy,
  Suspense,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowDown,
  BookOpen,
  ChartPie,
  CircleAlert,
  LoaderCircle,
} from "lucide-react";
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
import { locale, t } from "../i18n";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  PopoverTitle,
} from "@neoread/ui/components/popover";
const MessageMarkdown = lazy(() =>
  import("./MessageMarkdown").then((module) => ({
    default: module.MessageMarkdown,
  })),
);
import { useChatScroll } from "./useChatScroll";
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

function RunFooter({ run }: { run: ChatRun | undefined }) {
  if (!isSettled(run)) return null;
  const finished = new Date(run.finishedAt);
  const seconds = Math.floor(
    (finished.getTime() - Date.parse(run.startedAt)) / 1000,
  );
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${finished.getFullYear()}-${pad(finished.getMonth() + 1)}-${pad(finished.getDate())}`;
  const time = `${pad(finished.getHours())}:${pad(finished.getMinutes())}:${pad(finished.getSeconds())}`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const duration = `${hours ? `${hours}h` : ""}${hours || minutes ? `${minutes}m` : ""}${seconds % 60}s`;
  return (
    <p className="chat-status mt-2 flex flex-wrap gap-x-2 tabular-nums">
      <time dateTime={run.finishedAt}>{`${date} ${time}`}</time>
      <span>Δ {duration}</span>
    </p>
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
          documentId: "",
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
      if (stoppedOutput || isSettled(run) || run.instructions?.length)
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
  libraryResourcesFromTurnOnly = false,
  renderAnswer = (_message, content) => content,
  renderPendingAnswer = (_answer, content) => content,
}: {
  session: ChatSession;
  empty: ReactNode;
  extras: (message: Message) => ReactNode;
  references: (message: Message) => ReactNode;
  onRegenerate: () => void;
  regenerateDisabled?: boolean;
  libraryResourcesFromTurnOnly?: boolean;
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
  const scroll = useChatScroll(state.pending?.key);
  const pending = state.pending;
  const retryAction = chatRetryAction(state);
  const regenerable = retryAction === "regenerate";
  const usage = state.messages.at(-1)?.contextUsage;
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
  return (
    <div className="chat-thread">
      <ScrollArea className="chat-scroll" viewportRef={scroll.viewportRef}>
        <div className="chat-messages" ref={scroll.contentRef}>
          {!state.loaded && (
            <p className="chat-status">
              {state.loadError || t("正在加载对话…")}
            </p>
          )}
          {!state.messages.length && !pending && state.loaded && empty}
          {chatRows(state).map((row) => {
            const { key, message, pending: answer, run, stoppedOutput } = row;
            const assistant =
              !message || answer || message.role === "assistant";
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
            if (!libraryResourcesFromTurnOnly)
              resourceTools = withEarlierResources(resourceTools, allTools);
            const scopedTools = libraryResourcesFromTurnOnly
              ? allTools
              : resourceTools;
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
            const timestamp =
              message?.createdAt && !isSettled(run)
                ? new Date(message.createdAt)
                : undefined;
            const markdown = (text: string) => (
              <Suspense
                fallback={<div style={{ whiteSpace: "pre-wrap" }}>{text}</div>}
              >
                <LibraryResourceScope tools={scopedTools}>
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
                {(waiting || answer?.activity) && (
                  <Trace className="mb-2" role="status">
                    <TraceLine status="running">
                      <TraceIcon>
                        {answer.activity ? (
                          <BookOpen size={16} strokeWidth={1.5} />
                        ) : answer.fallback ||
                          !["codex", "claude", "kimi", "api"].includes(
                            answer.input.provider,
                          ) ? (
                          <LoaderCircle size={16} />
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
                  message ? (
                    renderAnswer(message, markdown(content))
                  ) : answer && answer === pending ? (
                    renderPendingAnswer(answer, markdown(content))
                  ) : answer || (stoppedOutput && content) ? (
                    markdown(content)
                  ) : null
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
                {showNotice && (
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
                    onRegenerate={
                      answer && canRegenerate ? onRegenerate : undefined
                    }
                    regenerateDisabled={state.busy || regenerateDisabled}
                    status={canRegenerate ? status : undefined}
                  />
                )}
                {message && extras(message)}
                {assistant && <RunFooter run={run} />}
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
                          {text.trim() &&
                            (message
                              ? renderAnswer(message, markdown(text))
                              : answer && answer === pending
                                ? renderPendingAnswer(answer, markdown(text))
                                : markdown(text))}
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
          {!state.busy && !retryAction && usage && (
            <ContextControl
              usage={usage}
              selected={!!state.compactBeforeSend}
              onToggle={() => session.toggleCompaction()}
            />
          )}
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

function ContextControl({
  usage,
  selected,
  onToggle,
}: {
  usage: NonNullable<Message["contextUsage"]>;
  selected: boolean;
  onToggle: () => void;
}) {
  const { tokens, contextWindow, compacted } = usage;
  const percent = Math.round((tokens / contextWindow) * 100);
  const label = t("上下文占用约 {{percent}}%", { percent });
  const details = t("上轮结束时约 {{tokens}} / {{limit}} tokens", {
    tokens: tokens.toLocaleString(locale()),
    limit: contextWindow.toLocaleString(locale()),
  });
  return (
    <div className="flex justify-end">
      <Popover>
        <PopoverTrigger
          render={
            <Button size="xs" variant={selected ? "secondary" : "ghost"} />
          }
          className="text-muted-foreground tabular-nums"
          aria-label={
            selected ? t("{{label}}，下次发送前压缩", { label }) : label
          }
          title={details}
        >
          <ChartPie aria-hidden="true" />
          {percent}%
        </PopoverTrigger>
        <PopoverContent align="end" side="top" className="w-64">
          <PopoverTitle>{label}</PopoverTitle>
          <p className="text-xs text-muted-foreground">{details}</p>
          {compacted !== undefined && (
            <p className="text-xs">
              {compacted ? t("上轮已压缩") : t("上轮没有可压缩的历史")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t(
              "压缩会总结较早的对话，保留最近的内容和完整聊天记录。可能产生额外用量。",
            )}
          </p>
          <Button
            size="sm"
            variant="outline"
            aria-pressed={selected}
            onClick={onToggle}
          >
            {selected ? t("取消压缩") : t("下次发送前压缩")}
          </Button>
        </PopoverContent>
      </Popover>
    </div>
  );
}
