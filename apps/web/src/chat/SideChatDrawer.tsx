import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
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
  api,
  randomUUID,
  sideChat,
  type ChatStreamEvent,
  type SideChatTurn,
} from "@neoread/api";
import type {
  DocumentLocation,
  LibraryResourceRef,
  Message,
  ReaderAdapter,
  SourceReference,
  TOCItem,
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
import { referenceLabel } from "../references";
import { openChatDocument } from "../store";
import { AnswerActions } from "./AnswerActions";
import { formatPromptWithAnswerQuote } from "./answer-selection";
import {
  ChatCitationNavigation,
  LibraryResourceSession,
  withEarlierResources,
} from "./citations";
import { LibraryResourceScope } from "./LibraryResourceLinks";
import { ToolActivities } from "./ToolActivities";
import { webSearchEnabled } from "./web-search";

const MessageMarkdown = lazy(() =>
  import("./MessageMarkdown").then((module) => ({
    default: module.MessageMarkdown,
  })),
);

const MAX_HISTORY_TURNS = 40;
// Stay safely under the server's 256,000-byte chatContextBytes limit so long
// multi-byte side-chat threads trim cleanly instead of looping on HTTP 413.
const MAX_HISTORY_BYTES = 248_000;
const MAX_TURN_RESOURCES = 200;
const utf8Encoder = new TextEncoder();

const utf8Bytes = (text: string) => utf8Encoder.encode(text).length;

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  const suffix = "…";
  const suffixBytes = utf8Bytes(suffix);
  const limit = maxBytes - suffixBytes;
  if (limit <= 0) return "";
  let out = "";
  let used = 0;
  for (const ch of text) {
    const size = utf8Bytes(ch);
    if (used + size > limit) break;
    out += ch;
    used += size;
  }
  return out.trimEnd() ? `${out.trimEnd()}${suffix}` : "";
}

function collectTurnResources(
  tools: ToolActivity[] | undefined,
): LibraryResourceRef[] {
  if (!tools?.length) return [];
  const resources: LibraryResourceRef[] = [];
  const seen = new Set<string>();
  for (const tool of tools) {
    for (const resource of tool.resources ?? []) {
      if (!resource.id || seen.has(resource.id)) continue;
      seen.add(resource.id);
      resources.push(resource);
      if (resources.length >= MAX_TURN_RESOURCES) return resources;
    }
  }
  return resources;
}

function parseResourceNumber(id: string | undefined): number {
  if (!id || !id.startsWith("R")) return 0;
  const n = Number(id.slice(1));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * Tracks the highest R-citation number already issued across inherited parent
 * resources and all drawer messages (even beyond per-turn history caps or
 * incomplete turns), preventing the server from ever reissuing an existing ID.
 */
export function maxSideChatResourceNumber(
  parentResourceTools: readonly ToolActivity[],
  messages: readonly Pick<SideChatMessage, "tools">[],
): number {
  let maxNumber = 0;
  const scanTools = (tools: readonly ToolActivity[] | undefined) => {
    for (const tool of tools ?? []) {
      for (const resource of tool.resources ?? []) {
        const n = parseResourceNumber(resource.id);
        if (n > maxNumber) maxNumber = n;
      }
    }
  };
  scanTools(parentResourceTools);
  for (const message of messages) {
    scanTools(message.tools);
  }
  return maxNumber;
}

type SideChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  quote?: string;
  question?: string;
  draft?: string;
  reasoning?: string;
  tools?: ToolActivity[];
  sources?: SourceReference[];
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

function sourceKeyOf(ref: SourceReference): string {
  return ref.sourceId ? `s:${ref.sourceId}` : `b:${ref.blockId ?? ""}`;
}

function mergeSources(
  previous: SourceReference[] | undefined,
  next: readonly SourceReference[],
): SourceReference[] {
  if (!next.length) return previous ?? [];
  const merged = previous ? previous.slice() : [];
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < merged.length; i++) {
    indexByKey.set(sourceKeyOf(merged[i]!), i);
  }
  for (const ref of next) {
    const key = sourceKeyOf(ref);
    const existing = indexByKey.get(key);
    if (existing !== undefined) {
      merged[existing] = ref;
    } else {
      indexByKey.set(key, merged.length);
      merged.push(ref);
    }
  }
  return merged;
}

function collectCompletedSources(
  messages: readonly SideChatMessage[],
): SourceReference[] {
  let collected: SourceReference[] | undefined;
  for (const message of messages) {
    if (
      message.role === "assistant" &&
      message.status === "completed" &&
      message.sources?.length
    ) {
      collected = mergeSources(collected, message.sources);
    }
  }
  return collected ?? [];
}

type ParentForkSnapshot = {
  baseMessageId: string;
  resourceTools: ToolActivity[];
};

function snapshotParentFork(
  parentMessages: readonly Message[] | undefined,
): ParentForkSnapshot {
  if (!parentMessages?.length) {
    return { baseMessageId: "", resourceTools: [] };
  }
  let lastAssistant = -1;
  for (let i = parentMessages.length - 1; i >= 0; i--) {
    if (parentMessages[i]?.role === "assistant") {
      lastAssistant = i;
      break;
    }
  }
  if (lastAssistant < 0) {
    return { baseMessageId: "", resourceTools: [] };
  }
  const resourceTools: ToolActivity[] = [];
  for (let i = 0; i <= lastAssistant; i++) {
    const msg = parentMessages[i];
    if (!msg) continue;
    for (const tool of msg.tools ?? []) {
      if (tool.resources?.length) resourceTools.push(tool);
    }
    const draftResources = msg.workbenchReportDraft?.resources;
    if (draftResources?.length) {
      resourceTools.push({
        id: `parent-draft-${msg.id}`,
        kind: "tool",
        tool: "workbench_report",
        title: "",
        startedAt: msg.createdAt,
        status: "completed",
        resources: draftResources,
      });
    }
  }
  return {
    baseMessageId: parentMessages[lastAssistant]!.id,
    resourceTools,
  };
}

type SideChatReaderNavigation = {
  documentId: string;
  toc: TOCItem[];
  adapter?: ReaderAdapter;
  onNavigate: (location: DocumentLocation, text: string) => Promise<void>;
};

function SideChatCitationScope({
  sources,
  sessionId,
  targetDocumentId,
  reader,
  children,
}: {
  sources?: SourceReference[];
  sessionId: string;
  targetDocumentId?: string;
  reader?: SideChatReaderNavigation;
  children: ReactNode;
}) {
  const [error, setError] = useState("");
  const requestRef = useRef<{ serial: number; abort?: AbortController }>({
    serial: 0,
  });
  const latestRef = useRef({ reader, sessionId, targetDocumentId });
  latestRef.current = { reader, sessionId, targetDocumentId };

  useEffect(() => {
    setError("");
    const current = requestRef.current;
    return () => {
      current.serial++;
      current.abort?.abort();
      current.abort = undefined;
    };
  }, [sessionId, targetDocumentId, reader?.documentId, reader?.adapter]);

  const canNavigate = !!(reader || targetDocumentId);
  const value = useMemo(() => {
    if (!sources?.length || !canNavigate) return undefined;
    const byKey = new Map<string, SourceReference>();
    const sourceIds: string[] = [];
    const previews: Record<string, { text: string; label: string }> = {};
    const toc = reader?.toc ?? [];
    const add = (key: string, ref: SourceReference) => {
      if (!key) return;
      const label = `${ref.sourceId ? `[${ref.sourceId}] · ` : ""}${referenceLabel(ref.location, toc)}`;
      if (!byKey.has(key)) sourceIds.push(key);
      byKey.set(key, ref);
      previews[key] = { text: ref.text, label };
    };
    for (const ref of sources) {
      if (ref.sourceId) add(ref.sourceId, ref);
      if (ref.blockId) add(ref.blockId, ref);
    }
    if (!sourceIds.length) return undefined;
    return {
      sourceIds,
      previews,
      navigate: (key: string) => {
        const ref = byKey.get(key);
        if (!ref) return;
        const {
          reader: currentReader,
          sessionId: currentSessionId,
          targetDocumentId: targetDocId,
        } = latestRef.current;
        const current = requestRef.current;
        current.abort?.abort();
        const controller = new AbortController();
        const serial = ++current.serial;
        current.abort = controller;
        const live = () =>
          serial === current.serial && !controller.signal.aborted;
        setError("");
        void (async () => {
          try {
            const docId = targetDocId || currentReader?.documentId;
            if (!docId) {
              throw new Error(t("阅读器尚未就绪，暂时无法跳转。"));
            }
            const inReader =
              !!currentReader && currentReader.documentId === docId;
            if (inReader && !currentReader.adapter) {
              throw new Error(t("阅读器尚未就绪，暂时无法跳转。"));
            }
            const verified = await api.validateEphemeralSource(
              docId,
              ref,
              controller.signal,
            );
            if (!live()) return;
            const target = verified.location ?? ref.location;
            if (inReader) {
              await currentReader.onNavigate(target, ref.text);
              if (live()) {
                currentReader.adapter?.flashReference?.(target, ref.text);
              }
              return;
            }
            await openChatDocument(docId, currentSessionId, target, ref.text);
          } catch (e) {
            if (live()) {
              setError(e instanceof Error ? e.message : String(e));
            }
          } finally {
            if (current.abort === controller) current.abort = undefined;
          }
        })();
      },
    };
  }, [sources, reader?.toc, canNavigate]);

  if (!value) return <>{children}</>;
  return (
    <ChatCitationNavigation.Provider value={value}>
      {children}
      {error && (
        <p role="alert" className="reference-error">
          {error}
        </p>
      )}
    </ChatCitationNavigation.Provider>
  );
}

/** Collect completed user/assistant pairs only, keeping provider turn alternation, resource numbering, and byte budget valid. */
export function buildSideChatHistory(
  messages: readonly Pick<SideChatMessage, "role" | "content" | "status" | "tools">[],
  maxBytes = MAX_HISTORY_BYTES,
): SideChatTurn[] {
  type CompletedPair = {
    userContent: string;
    assistantContent: string;
    resources: LibraryResourceRef[];
  };
  const pairs: CompletedPair[] = [];
  for (let i = 0; i + 1 < messages.length; i += 2) {
    const user = messages[i];
    const assistant = messages[i + 1];
    const userContent = user?.content.trim() ?? "";
    const assistantContent = assistant?.content.trim() ?? "";
    if (
      user?.role === "user" &&
      assistant?.role === "assistant" &&
      assistant.status === "completed" &&
      userContent &&
      assistantContent
    ) {
      pairs.push({
        userContent,
        assistantContent,
        resources: collectTurnResources(assistant.tools),
      });
    }
  }
  if (!pairs.length) return [];

  const maxPairs = Math.floor(MAX_HISTORY_TURNS / 2);
  const kept: CompletedPair[] = [];
  let usedBytes = 0;
  let splitIndex = pairs.length;
  for (let i = pairs.length - 1; i >= 0 && kept.length < maxPairs; i--) {
    const pair = pairs[i];
    const resBytes = pair.resources.length
      ? utf8Bytes(JSON.stringify(pair.resources))
      : 0;
    const pairBytes =
      utf8Bytes(pair.userContent) + utf8Bytes(pair.assistantContent) + resBytes;
    if (usedBytes + pairBytes > maxBytes) break;
    kept.unshift({ ...pair, resources: pair.resources.slice() });
    usedBytes += pairBytes;
    splitIndex = i;
  }

  // Fallback when even the latest single pair alone exceeds the byte budget:
  // trim it to fit instead of failing every subsequent turn with HTTP 413.
  if (!kept.length) {
    const latest = pairs[pairs.length - 1];
    const candidateResources: LibraryResourceRef[] = [];
    const resourceBudget = Math.floor(maxBytes / 4);
    for (const resource of latest.resources) {
      const next = [...candidateResources, resource];
      if (utf8Bytes(JSON.stringify(next)) > resourceBudget) break;
      candidateResources.push(resource);
    }
    const candidateResBytes = candidateResources.length
      ? utf8Bytes(JSON.stringify(candidateResources))
      : 0;
    const textBudget = maxBytes - candidateResBytes;
    const userBudget = Math.floor(textBudget / 3);
    const userContent = truncateUtf8(latest.userContent, userBudget);
    const remaining = textBudget - utf8Bytes(userContent);
    const assistantContent = truncateUtf8(latest.assistantContent, remaining);
    if (!userContent || !assistantContent) return [];
    usedBytes =
      utf8Bytes(userContent) + utf8Bytes(assistantContent) + candidateResBytes;
    kept.push({ userContent, assistantContent, resources: candidateResources });
    splitIndex = pairs.length - 1;
  }

  // Preserve earlier library resource IDs (R1, R2, ...) from dropped pairs so
  // subsequent turns never overwrite citation IDs still visible in the drawer.
  if (splitIndex > 0) {
    const first = kept[0];
    const seen = new Set<string>();
    for (const pair of kept) {
      for (const res of pair.resources) seen.add(res.id);
    }
    const baseResBytes = first.resources.length
      ? utf8Bytes(JSON.stringify(first.resources))
      : 0;
    const carried: LibraryResourceRef[] = [];
    for (let i = 0; i < splitIndex; i++) {
      for (const res of pairs[i].resources) {
        if (seen.has(res.id)) continue;
        if (carried.length + first.resources.length >= MAX_TURN_RESOURCES) break;
        const merged = [...carried, ...first.resources, res];
        const delta = utf8Bytes(JSON.stringify(merged)) - baseResBytes;
        if (usedBytes + delta > maxBytes) continue;
        seen.add(res.id);
        carried.push(res);
      }
    }
    if (carried.length) {
      first.resources = [...carried, ...first.resources];
    }
  }

  const history: SideChatTurn[] = [];
  for (const pair of kept) {
    history.push(
      { role: "user", content: pair.userContent },
      pair.resources.length
        ? {
            role: "assistant",
            content: pair.assistantContent,
            resources: pair.resources,
          }
        : { role: "assistant", content: pair.assistantContent },
    );
  }
  return history;
}

type SideChatDrawerProps = {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  parentMessages?: readonly Message[];
  parentLoaded?: boolean;
  documentId?: string;
  originDocumentId?: string;
  reader?: SideChatReaderNavigation;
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
  parentMessages,
  parentLoaded,
  documentId,
  originDocumentId,
  reader,
  provider,
  webSearch,
  initialQuote,
  getReadingLocation,
}: SideChatDrawerProps) {
  const parentReady = parentLoaded !== false;
  const [messages, setMessages] = useState<SideChatMessage[]>([]);
  const [fork, setFork] = useState<ParentForkSnapshot>(() =>
    parentReady ? snapshotParentFork(parentMessages) : { baseMessageId: "", resourceTools: [] },
  );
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

  const canSend = !busy && parentReady && !!provider && (!!draft.trim() || !!quote);

  const send = async () => {
    const typed = draft.trim();
    const attachedQuote = quote.trim();
    if ((!typed && !attachedQuote) || busy || !provider || !parentReady) return;
    const question =
      typed || t("请结合当前上下文，简明解释这段内容。");
    const prompt = formatPromptWithAnswerQuote(
      question,
      attachedQuote || undefined,
    );
    const history = buildSideChatHistory(messages);
    const inheritedSources = collectCompletedSources(messages);
    const activeFork =
      messages.length === 0 ? snapshotParentFork(parentMessages) : fork;
    if (messages.length === 0) {
      setFork(activeFork);
    }
    const maxResourceNumber = maxSideChatResourceNumber(
      activeFork.resourceTools,
      messages,
    );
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
        sources: inheritedSources.length ? inheritedSources : undefined,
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
      if (event.event === "sources") {
        updateAssistant(assistantId, (item) => ({
          ...item,
          sources: mergeSources(item.sources, event.data.sources),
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
          sources: inheritedSources.length ? inheritedSources : undefined,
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
          baseMessageId:
            parentMessages !== undefined ? activeFork.baseMessageId : undefined,
          focusedDocumentId: documentId || undefined,
          readingLocation: getReadingLocation?.(),
          webSearch: webSearchEnabled(provider, webSearch),
          history,
          maxResourceNumber:
            maxResourceNumber > 0 ? maxResourceNumber : undefined,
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

  let resourceTools: ToolActivity[] = fork.resourceTools;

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
              setFork(
                parentReady
                  ? snapshotParentFork(parentMessages)
                  : { baseMessageId: "", resourceTools: [] },
              );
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
        <LibraryResourceSession value={sessionId}>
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
                      <SideChatCitationScope
                        sources={message.sources}
                        sessionId={sessionId}
                        targetDocumentId={documentId || originDocumentId}
                        reader={reader}
                      >
                        <MessageMarkdown
                          content={visibleContent}
                          generating={generating}
                        />
                      </SideChatCitationScope>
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
        </LibraryResourceSession>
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
              !parentReady
                ? t("正在阅读上下文…")
                : quote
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
