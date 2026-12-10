import {
  LibraryResourceScope,
  withEarlierResources,
} from "./LibraryResourceLinks";
import { ToolActivities } from "./ToolActivities";
import { lazy, Suspense, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowDown, BookOpen, GitFork, LoaderCircle, Pencil } from "lucide-react";
import { ProviderGlyph } from "../ProviderIdentity";
import type { ActionProposal, Annotation, Message, ToolActivity } from "@neoread/core";
import { api, RequestError } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import { Input } from "@neoread/ui/components/input";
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
import { MentionChips } from "./MentionChips";
import { ProposalCard } from "./ProposalCard";
import { applyProposal } from "./proposal-actions";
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
};
export function chatRows(state: ChatSnapshot): ChatRow[] {
  const { pending } = state;
  const rows: ChatRow[] = state.messages.map((message) => ({
    key: state.messageKeys[message.id] || message.id,
    message,
    pending: pending?.savedId === message.id ? pending : undefined,
  }));
  for (const answer of state.archived) {
    const userIndex = rows.findIndex((row) => row.key === `${answer.key}-user`);
    rows.splice(userIndex < 0 ? rows.length : userIndex + 1, 0, {
      key: answer.key,
      pending: answer,
    });
  }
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
          mentions: pending.input.mentions,
          context: pending.input.context,
          readingLocation: pending.input.readingLocation,
          references: pending.input.references,
          attachments: pending.input.attachments,
          createdAt: "",
        },
      });
    rows.push({ key: pending.key, pending });
  }
  return rows;
}
export function AssistantPanel({
  session,
  empty,
  extras,
  references,
  onRegenerate,
  onAnnotationsUpdated,
  onSaveToNote,
  noteTargetsForMessage,
  onExportMarkdown,
  onForkMessage,
  onEditAndRerun,
  regenerateDisabled = false,
  renderAnswer = (_message, content) => content,
  renderPendingAnswer = (_answer, content) => content,
}: {
  session: ChatSession;
  empty: ReactNode;
  extras: (message: Message) => ReactNode;
  references: (message: Message) => ReactNode;
  onRegenerate: () => void;
  onAnnotationsUpdated?: (annotations: Annotation[]) => void;
  onSaveToNote?: (message: Message, documentId?: string) => Promise<void> | void;
  noteTargetsForMessage?: (message: Message) => { id: string; title: string }[];
  onExportMarkdown?: (message: Message) => Promise<void> | void;
  onForkMessage?: (message: Message) => Promise<void> | void;
  onEditAndRerun?: (message: Message, nextContent: string) => Promise<void> | void;
  regenerateDisabled?: boolean;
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
  const [rephrasing, setRephrasing] = useState(false);
  const [resumeText, setResumeText] = useState("");
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  async function confirm(
    message: Message | undefined,
    save: () => Promise<{
      proposal: ActionProposal;
      updatedAnnotations?: Annotation[];
    }>,
  ) {
    if (!message) return;
    try {
      const result = await save();
      session.updateProposal(message.id, result.proposal);
      if (result.updatedAnnotations?.length)
        onAnnotationsUpdated?.(result.updatedAnnotations);
    } catch (error) {
      // Another view (or a previous request with a lost response) may have confirmed first.
      if (error instanceof RequestError && error.status === 409)
        await session.load();
      throw error;
    }
  }
  // Rows render in order, so each answer also sees earlier turns' resources.
  let resourceTools: ToolActivity[] = [];
  return (
    <div className="chat-thread">
      <ScrollArea className="chat-scroll" viewportRef={scroll.viewportRef}>
        <div className="chat-messages" ref={scroll.contentRef}>
          {!state.loaded && (
            <p className="chat-status">{state.loadError || "正在加载对话…"}</p>
          )}
          {!state.messages.length && !pending && state.loaded && empty}
          {chatRows(state).map(({ key, message, pending: answer }) => {
            const assistant = answer || message?.role === "assistant",
              content = answer
                ? answer.content + (answer.draft || "")
                : (message?.content ?? "");
            // Reasoning of only line breaks has nothing to show.
            const reasoning = (
              answer?.reasoning ??
              message?.reasoning ??
              ""
            ).trim();
            const tools = answer?.tools ?? message?.tools;
            resourceTools = withEarlierResources(resourceTools, tools);
            const scopedTools = resourceTools;
            const timeline =
              answer?.workTimeline?.filter((part) => part.kind !== "draft") ??
              message?.workTimeline;
            const waiting =
              answer?.phase === "generating" &&
              !content &&
              !reasoning &&
              !timeline?.some(
                (part) => part.kind === "reasoning" && !!part.text.trim(),
              ) &&
              !tools?.some((tool) => tool.status === "running");
            const proposals = message ? message.proposals : answer?.proposals;
            const timestamp = message?.createdAt
              ? new Date(message.createdAt)
              : undefined;
            const markdown = (
              <Suspense
                fallback={
                  <div style={{ whiteSpace: "pre-wrap" }}>{content}</div>
                }
              >
                <LibraryResourceScope tools={scopedTools}>
                  <MessageMarkdown
                    content={content}
                    generating={answer?.phase === "generating"}
                  />
                </LibraryResourceScope>
              </Suspense>
            );
            return (
              <div
                key={key}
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
                            !!answer &&
                            ["incomplete", "unconfirmed", "cancelled"].includes(
                              answer.phase,
                            ),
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
                        {answer.notice || "正在等待回答…"}
                      </TraceTitle>
                    </TraceLine>
                  </Trace>
                )}
                {assistant ? (
                  message ? (
                    renderAnswer(message, markdown)
                  ) : answer && answer === pending ? (
                    renderPendingAnswer(answer, markdown)
                  ) : (
                    markdown
                  )
                ) : (
                  <>
                    {message && references(message)}
                    <MentionChips mentions={message?.mentions} />
                    {message?.skill && (
                      <Badge
                        variant="secondary"
                        className="mb-1 max-w-full bg-background"
                      >
                        <span className="truncate">/{message.skill}</span>
                      </Badge>
                    )}
                    {editingMessageId && editingMessageId === message?.id ? (
                      <form
                        className="mt-1 space-y-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const trimmed = editingText.trim();
                          if (!trimmed || !message || !onEditAndRerun) return;
                          setEditingMessageId(null);
                          setEditingText("");
                          void onEditAndRerun(message, trimmed);
                        }}
                      >
                        <Input
                          aria-label="编辑历史提问"
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          className="h-8 bg-background text-sm"
                        />
                        <div className="flex items-center gap-1">
                          <Button
                            type="submit"
                            size="xs"
                            disabled={state.busy || !editingText.trim()}
                          >
                            分支重发
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              setEditingMessageId(null);
                              setEditingText("");
                            }}
                          >
                            取消
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="chat-question">{content}</div>
                        {message &&
                          !state.busy &&
                          message.createdAt &&
                          (onEditAndRerun || onForkMessage) && (
                            <div className="mt-1 flex items-center gap-0.5 text-muted-foreground">
                              {onEditAndRerun && (
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label="编辑并分支重发"
                                  title="编辑并分支重发"
                                  onClick={() => {
                                    setEditingMessageId(message.id);
                                    setEditingText(message.content);
                                  }}
                                >
                                  <Pencil className="size-3" aria-hidden="true" />
                                </Button>
                              )}
                              {onForkMessage && (
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label="从此分支新会话"
                                  title="从此分支新会话"
                                  onClick={() => void onForkMessage(message)}
                                >
                                  <GitFork className="size-3" aria-hidden="true" />
                                </Button>
                              )}
                            </div>
                          )}
                      </>
                    )}
                  </>
                )}
                {assistant && proposals?.map((proposal) => (
                  <ProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    streaming={!message}
                    onApply={(request) =>
                      confirm(message, () => applyProposal(proposal, request))
                    }
                    onDismiss={() =>
                      confirm(message, () => api.dismissChatProposal(proposal.id))
                    }
                  />
                ))}
                {answer?.fallback && (
                  <p className="chat-status">{answer.fallback}</p>
                )}
                {answer?.notice && !waiting && !answer.activity && !regenerable && (
                  <p role="status" className="chat-status">
                    {answer.notice}
                  </p>
                )}
                {assistant && (!!content || (answer && regenerable)) && (
                  <AnswerActions
                    content={content}
                    timestamp={timestamp}
                    usage={message?.usage ?? answer?.usage}
                    onRegenerate={answer && regenerable ? onRegenerate : undefined}
                    regenerateDisabled={state.busy || regenerateDisabled}
                    onSaveToNote={
                      message && onSaveToNote
                        ? (documentId) => onSaveToNote(message, documentId)
                        : undefined
                    }
                    noteTargets={
                      message && noteTargetsForMessage
                        ? noteTargetsForMessage(message)
                        : undefined
                    }
                    onExportMarkdown={
                      message && onExportMarkdown
                        ? () => onExportMarkdown(message)
                        : undefined
                    }
                    onFork={
                      message && onForkMessage && !state.busy
                        ? () => void onForkMessage(message)
                        : undefined
                    }
                    status={answer && regenerable ? answer.notice : undefined}
                  />
                )}
                {message && extras(message)}
              </div>
            );
          })}
          {retryAction && retryAction !== "regenerate" && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                disabled={state.busy}
                onClick={() => {
                  if (retryAction === "continue") void session.continueRun();
                  else if (retryAction === "reconnect")
                    void session.reconnect();
                  else void session.retrySync();
                }}
              >
                {
                  {
                    reload: "重新加载",
                    sync: "恢复回答",
                    continue: "继续",
                    reconnect: "重新连接",
                  }[retryAction]
                }
              </Button>
              {retryAction === "continue" && !rephrasing && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={state.busy}
                  onClick={() => setRephrasing(true)}
                >
                  基于已读换个问法继续
                </Button>
              )}
              {retryAction === "continue" && rephrasing && (
                <form
                  className="flex w-full items-center gap-1.5 pt-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = resumeText.trim();
                    if (!trimmed || state.busy) return;
                    setRephrasing(false);
                    setResumeText("");
                    void session.continueRun({ prompt: trimmed });
                  }}
                >
                  <Input
                    aria-label="补充或调整问题"
                    placeholder="基于已读资料，输入新的追问或方向…"
                    value={resumeText}
                    onChange={(e) => setResumeText(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={state.busy || !resumeText.trim()}
                  >
                    继续
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRephrasing(false);
                      setResumeText("");
                    }}
                  >
                    取消
                  </Button>
                </form>
              )}
            </div>
          )}
          {pending?.configSwitchAvailable && !state.busy && (
            <div className="flex items-center gap-1.5 pt-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void session.continueRun({ allowProviderSwitch: true })
                }
              >
                用当前模型继续
              </Button>
            </div>
          )}
        </div>
      </ScrollArea>
      {!scroll.following && (
        <Button
          className="chat-follow"
          variant="outline"
          size="icon"
          aria-label="回到底部"
          title="回到底部"
          onClick={scroll.bottom}
        >
          <ArrowDown aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
