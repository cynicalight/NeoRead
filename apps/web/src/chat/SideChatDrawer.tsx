import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  ArrowUp,
  CircleAlert,
  LoaderCircle,
  MessageSquareDashed,
  Quote,
  RotateCcw,
  Square,
  X,
} from "lucide-react";
import {
  randomUUID,
  sideChat,
  type ChatStreamEvent,
  type SideChatTurn,
} from "@neoread/api";
import type {
  DocumentLocation,
  ToolActivity,
  WebSearchConfig,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { Textarea } from "@neoread/ui/components/textarea";
import {
  Trace,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@neoread/ui/components/trace";
import { ProviderGlyph } from "../ProviderIdentity";
import { t } from "../i18n";
import { AnswerActions } from "./AnswerActions";
import { formatPromptWithAnswerQuote } from "./answer-selection";
import { withEarlierResources } from "./citations";
import { LibraryResourceScope } from "./LibraryResourceLinks";
import { ToolActivities } from "./ToolActivities";
import { webSearchEnabled } from "./web-search";

const MessageMarkdown = lazy(() =>
  import("./MessageMarkdown").then((module) => ({
    default: module.MessageMarkdown,
  })),
);

const MAX_HISTORY_TURNS = 40;

type SideChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  quote?: string;
  question?: string;
  draft?: string;
  reasoning?: string;
  tools?: ToolActivity[];
  activity?: string;
  fallback?: string;
  status?: "generating" | "completed" | "incomplete" | "cancelled";
  error?: string;
  errorKind?: string;
  createdAt?: string;
};

function mergeTool(
  tools: ToolActivity[] | undefined,
  next: ToolActivity,
): ToolActivity[] {
  if (!tools?.length) return [next];
  const index = tools.findIndex((item) => item.id === next.id);
  if (index < 0) return [...tools, next];
  const updated = tools.slice();
  updated[index] = next;
  return updated;
}

function failRunningTools(
  tools: ToolActivity[] | undefined,
  status: "failed" | "cancelled",
): ToolActivity[] | undefined {
  if (!tools?.some((item) => item.status === "running")) return tools;
  return tools.map((item) =>
    item.status === "running" ? { ...item, status } : item,
  );
}

/** Collect completed user/assistant pairs only, keeping provider turn alternation valid. */
function buildHistory(messages: readonly SideChatMessage[]): SideChatTurn[] {
  const history: SideChatTurn[] = [];
  for (let i = 0; i + 1 < messages.length; i += 2) {
    const user = messages[i];
    const assistant = messages[i + 1];
    if (
      user?.role === "user" &&
      assistant?.role === "assistant" &&
      assistant.status === "completed" &&
      assistant.content.trim()
    ) {
      history.push(
        { role: "user", content: user.content },
        { role: "assistant", content: assistant.content },
      );
    }
  }
  if (history.length <= MAX_HISTORY_TURNS) return history;
  // Keep an even number of trailing entries so history always starts on a user turn.
  return history.slice(-(MAX_HISTORY_TURNS - (MAX_HISTORY_TURNS % 2)));
}

type SideChatDrawerProps = {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  documentId?: string;
  provider: string;
  webSearch?: WebSearchConfig;
  initialQuote?: string;
  getReadingLocation?: () => DocumentLocation | undefined;
};

export function SideChatDrawer(props: SideChatDrawerProps) {
  if (!props.open || !props.sessionId) return null;
  return <SideChatDrawerBody key={props.sessionId} {...props} />;
}

function SideChatDrawerBody({
  onClose,
  sessionId,
  documentId,
  provider,
  webSearch,
  initialQuote,
  getReadingLocation,
}: SideChatDrawerProps) {
  const [messages, setMessages] = useState<SideChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [quote, setQuote] = useState(() => initialQuote?.trim() ?? "");
  const [busy, setBusy] = useState(false);
  const runSerialRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);

  useEffect(() => {
    const next = initialQuote?.trim();
    if (!next) return;
    setQuote(next);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [initialQuote]);

  // Ephemeral by design: unmounting (on close or session switch) cancels streams and discards state.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      runSerialRef.current++;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  // Keep scrolled to the newest output while the user stays near the bottom.
  useEffect(() => {
    if (!followingRef.current) return;
    const viewport = viewportRef.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [messages]);

  const updateAssistant = (
    assistantId: string,
    updater: (message: SideChatMessage) => SideChatMessage,
  ) => {
    setMessages((previous) =>
      previous.map((item) => (item.id === assistantId ? updater(item) : item)),
    );
  };

  const stop = () => {
    if (!busy) return;
    runSerialRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setMessages((previous) =>
      previous.map((item) =>
        item.role === "assistant" && item.status === "generating"
          ? {
              ...item,
              status: "cancelled",
              activity: undefined,
              tools: failRunningTools(item.tools, "cancelled"),
            }
          : item,
      ),
    );
  };

  const canSend = !busy && !!provider && (!!draft.trim() || !!quote);

  const send = async () => {
    const typed = draft.trim();
    const attachedQuote = quote.trim();
    if ((!typed && !attachedQuote) || busy || !provider) return;
    const question =
      typed || t("请结合当前上下文，简明解释这段内容。");
    const prompt = formatPromptWithAnswerQuote(
      question,
      attachedQuote || undefined,
    );
    const history = buildHistory(messages);
    const serial = ++runSerialRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const now = new Date().toISOString();
    const userId = randomUUID();
    const assistantId = randomUUID();
    followingRef.current = true;
    setDraft("");
    setQuote("");
    setBusy(true);
    setMessages((previous) => [
      ...previous,
      {
        id: userId,
        role: "user",
        content: prompt,
        quote: attachedQuote || undefined,
        question,
        createdAt: now,
      },
      {
        id: assistantId,
        role: "assistant",
        content: "",
        status: "generating",
      },
    ]);

    let terminal = false;
    const handleEvent = (event: ChatStreamEvent) => {
      if (runSerialRef.current !== serial) return;
      if (event.event === "reasoning") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          reasoning: (item.reasoning ?? "") + event.data.text,
        }));
        return;
      }
      if (event.event === "tool") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          tools: mergeTool(item.tools, event.data),
        }));
        return;
      }
      if (event.event === "draft") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          draft: event.data.reset ? "" : (item.draft ?? "") + event.data.text,
          activity: event.data.reset ? item.activity : undefined,
        }));
        return;
      }
      if (event.event === "delta") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          draft: "",
          content: item.content + event.data.text,
          activity: undefined,
        }));
        return;
      }
      if (event.event === "activity") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          activity: event.data.message,
        }));
        return;
      }
      if (event.event === "status") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          activity:
            event.data.status === "reading-image"
              ? t("正在阅读图片…")
              : t("正在阅读上下文…"),
        }));
        return;
      }
      if (event.event === "fallback") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          activity: undefined,
          fallback: event.data.message,
        }));
        return;
      }
      if (event.event === "error") {
        terminal = true;
        updateAssistant(assistantId, (item) => ({
          ...item,
          status: "incomplete",
          activity: undefined,
          error: event.data.error,
          errorKind: event.data.kind,
          tools: failRunningTools(item.tools, "failed"),
        }));
        return;
      }
      if (event.event === "done") {
        terminal = true;
        updateAssistant(assistantId, (item) => ({
          ...item,
          content: item.content || item.draft || "",
          draft: "",
          status: "completed",
          activity: undefined,
          createdAt: new Date().toISOString(),
        }));
      }
    };

    try {
      await sideChat(
        sessionId,
        {
          provider,
          prompt,
          focusedDocumentId: documentId || undefined,
          readingLocation: getReadingLocation?.(),
          webSearch: webSearchEnabled(provider, webSearch),
          history,
        },
        controller.signal,
        handleEvent,
      );
      if (runSerialRef.current !== serial) return;
      if (!terminal && !controller.signal.aborted) {
        updateAssistant(assistantId, (item) => ({
          ...item,
          status: "incomplete",
          activity: undefined,
          error: item.error || t("回答连接中断"),
          tools: failRunningTools(item.tools, "failed"),
        }));
      }
    } catch (error) {
      if (runSerialRef.current !== serial || controller.signal.aborted) return;
      if (!terminal) {
        const message =
          error instanceof Error ? error.message : t("回答连接中断");
        updateAssistant(assistantId, (item) => ({
          ...item,
          status: "incomplete",
          activity: undefined,
          error: message,
          tools: failRunningTools(item.tools, "failed"),
        }));
      }
    } finally {
      if (runSerialRef.current === serial) {
        abortRef.current = null;
        setBusy(false);
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (busy) stop();
      else onClose();
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      if (canSend) void send();
    }
  };

  const handleViewportScroll = () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    followingRef.current =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 48;
  };

  let resourceTools: ToolActivity[] = [];

  return (
    <section
      className="side-chat-drawer"
      role="region"
      aria-label={t("临时支线")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (busy) stop();
          else onClose();
        }
      }}
    >
      <header className="side-chat-header">
        <MessageSquareDashed
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="shrink-0 text-xs font-medium text-foreground">
              {t("临时支线")}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              {t("继承上下文 · 不写入主线")}
            </span>
          </div>
        </div>
        {messages.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={busy}
            aria-label={t("清空临时支线")}
            title={t("清空临时支线")}
            onClick={() => {
              setMessages([]);
              followingRef.current = true;
              requestAnimationFrame(() => inputRef.current?.focus());
            }}
          >
            <RotateCcw />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("关闭临时支线")}
          title={t("关闭临时支线")}
          onClick={onClose}
        >
          <X />
        </Button>
      </header>

      <ScrollArea
        className="side-chat-scroll"
        viewportRef={viewportRef}
        onScrollCapture={handleViewportScroll}
      >
        <div className="side-chat-messages">
          {!messages.length && (
            <p className="side-chat-empty">
              {t(
                "临时追问不懂的名词或细节，已继承当前主线上下文，支持多轮追问，关闭后不留记录。",
              )}
            </p>
          )}
          {messages.map((message) => {
            if (message.role === "user") {
              return (
                <div key={message.id} className="chat-message user">
                  <div className="chat-user-bubble">
                    {message.quote && (
                      <div className="side-chat-user-quote">
                        <Quote className="size-3 shrink-0" aria-hidden="true" />
                        <span>{message.quote}</span>
                      </div>
                    )}
                    <div className="chat-question">
                      {message.question ?? message.content}
                    </div>
                  </div>
                </div>
              );
            }
            const generating = message.status === "generating";
            const visibleContent = message.content + (message.draft ?? "");
            const reasoning = (message.reasoning ?? "").trim();
            resourceTools = withEarlierResources(resourceTools, message.tools);
            const waiting =
              generating &&
              !visibleContent &&
              !reasoning &&
              !message.tools?.some((tool) => tool.status === "running");

            return (
              <div key={message.id} className="chat-message assistant">
                <ToolActivities
                  tools={message.tools}
                  thinking={
                    reasoning
                      ? {
                          text: reasoning,
                          active: generating && !visibleContent,
                          incomplete:
                            message.status === "incomplete" ||
                            message.status === "cancelled",
                        }
                      : undefined
                  }
                />
                {(waiting || message.activity) && (
                  <Trace className="mb-2" role="status">
                    <TraceLine status="running">
                      <TraceIcon>
                        {!["codex", "claude", "kimi", "api"].includes(
                          provider,
                        ) ? (
                          <LoaderCircle
                            size={16}
                            className="motion-safe:animate-spin"
                          />
                        ) : (
                          <ProviderGlyph provider={provider} size={16} />
                        )}
                      </TraceIcon>
                      <TraceTitle title={message.activity}>
                        {message.activity || t("正在等待回答…")}
                      </TraceTitle>
                    </TraceLine>
                  </Trace>
                )}
                {visibleContent && (
                  <Suspense
                    fallback={
                      <div style={{ whiteSpace: "pre-wrap" }}>
                        {visibleContent}
                      </div>
                    }
                  >
                    <LibraryResourceScope tools={resourceTools}>
                      <MessageMarkdown
                        content={visibleContent}
                        generating={generating}
                      />
                    </LibraryResourceScope>
                  </Suspense>
                )}
                {message.fallback && (
                  <p className="chat-status">{message.fallback}</p>
                )}
                {message.status === "cancelled" && !message.error && (
                  <p className="chat-status" role="status">
                    {t("已停止")}
                  </p>
                )}
                {message.error && (
                  <p className="chat-status" role="alert">
                    <span className="inline-flex items-start gap-1.5 text-destructive">
                      <CircleAlert
                        className="mt-0.5 size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{message.error}</span>
                    </span>
                  </p>
                )}
                {!generating && visibleContent && (
                  <AnswerActions
                    content={visibleContent}
                    timestamp={
                      message.createdAt
                        ? new Date(message.createdAt)
                        : undefined
                    }
                  />
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>

      <div className="side-chat-compose-wrap">
        {quote && (
          <div className="side-chat-quote" data-side-chat-quote>
            <Quote
              className="size-3 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate">{quote}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("移除临时引用")}
              title={t("移除临时引用")}
              onClick={() => setQuote("")}
            >
              <X />
            </Button>
          </div>
        )}
        <div className="side-chat-compose">
          <Textarea
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              quote
                ? t("按 Enter 直接解释，或输入你想追问的问题…")
                : t("临时问一个名词或细节，不影响主线…")
            }
            aria-label={t("临时支线提问")}
          />
          {busy ? (
            <Button
              type="button"
              size="icon-sm"
              className="shrink-0 rounded-full"
              aria-label={t("停止回答")}
              title={t("停止回答")}
              onClick={stop}
            >
              <Square />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              className="shrink-0 rounded-full"
              aria-label={t("发送问题")}
              title={t("发送问题")}
              disabled={!canSend}
              onClick={() => void send()}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
