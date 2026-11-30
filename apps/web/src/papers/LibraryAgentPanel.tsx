import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import {
  Bot,
  ChevronDown,
  Folder,
  LoaderCircle,
  Send,
  Square,
  X,
} from "lucide-react";
import { api } from "@neoread/api";
import type { LibraryChatScope, LibraryChatSession } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Textarea } from "@neoread/ui/components/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { toast } from "sonner";
import { ModelSelector } from "../ModelSelector";
import { useReaderStore } from "../store";
import { AssistantPanel } from "../chat/AssistantPanel";
import { SessionPicker } from "../chat/SessionPicker";
import {
  forgetLibraryChatSession,
  getChatSession,
} from "../chat/session-registry";
import {
  createLibraryChatDraft,
  forgetLibraryChatDraft,
  libraryChatDraft,
  libraryChatOwner,
  libraryChatSaved,
  listLibraryChatDrafts,
  saveLibraryChatDraft,
} from "../chat/library-chat-drafts";
import { LibraryAnswer, LiveLibraryAnswer } from "./LibrarySources";
import { dragHorizontally, resizeStep } from "./resize";

const prompts = new Map<string, string>();
const selectionKey = "neoread.library-chat-selections";
const categoryKey = (scope: LibraryChatScope) =>
  scope.categoryKey ?? scope.category;
const clampWidth = (width: number) =>
  Math.round(Math.min(780, Math.max(280, width)));

function savedSelections(): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(selectionKey) ?? "{}");
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

export function LibraryAgentPanel({
  scope,
  onClose,
  onSettings,
  width,
  onWidthChange,
}: {
  scope: LibraryChatScope;
  onClose: () => void;
  onSettings: () => void;
  width?: number;
  onWidthChange?: (width: number) => void;
}) {
  const provider = useReaderStore((state) => state.aiConfig?.primary || "");
  const [sessions, setSessions] = useState<LibraryChatSession[]>([]);
  const [selected, setSelected] = useState(savedSelections);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const pane = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const request = useRef<AbortController>(undefined);
  const key = categoryKey(scope);
  const select = (id: string) =>
    setSelected((items) => ({ ...items, [key]: id }));

  useEffect(() => {
    localStorage.setItem(selectionKey, JSON.stringify(selected));
  }, [selected]);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const items = await api.libraryChatSessions(
        AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      );
      if (controller.signal.aborted) return;
      // A lost create response can still leave a valid saved record.
      for (const item of items) forgetLibraryChatDraft(item.id);
      setSessions([...listLibraryChatDrafts(), ...items]);
      setError("");
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const saved = (event: Event) => {
      const item = (event as CustomEvent<LibraryChatSession>).detail;
      setSessions((items) => [
        item,
        ...items.filter(({ id }) => id !== item.id),
      ]);
      void refresh();
    };
    window.addEventListener(libraryChatSaved, saved);
    void refresh();
    return () => {
      mounted.current = false;
      request.current?.abort();
      window.removeEventListener(libraryChatSaved, saved);
    };
  }, [refresh]);

  const visible = sessions.filter((item) =>
    item.scope.categoryKey && scope.categoryKey
      ? item.scope.categoryKey === scope.categoryKey
      : item.scope.category === scope.category,
  );
  const current = visible.find(({ id }) => id === selected[key]) ?? visible[0];
  useEffect(() => {
    if (current)
      setSelected((items) =>
        items[key] === current.id ? items : { ...items, [key]: current.id },
      );
  }, [key, current?.id]);

  const create = useCallback(() => {
    if (!scope.documentIds.length) return;
    if (current && libraryChatDraft(current.id)) {
      const chat = getChatSession(libraryChatOwner, current.id).getSnapshot();
      if (!chat.pending && !chat.busy) return;
    }
    const draft = createLibraryChatDraft(provider || "api", scope);
    setSessions((items) => [draft, ...items]);
    setSelected((items) => ({ ...items, [key]: draft.id }));
  }, [current, key, provider, scope]);

  useEffect(() => {
    if (!loading && !error && !current) create();
  }, [loading, error, current, create]);

  const rename = async (id: string, name: string) => {
    const title = name.trim();
    if (!title) return;
    const draft = libraryChatDraft(id);
    const saved =
      draft &&
      (await saveLibraryChatDraft(id, provider || draft.provider, title, true));
    if (!saved?.titleManual || saved.title !== title)
      await api.updateChatSession(libraryChatOwner, id, { title });
    await refresh();
  };

  const remove = async (id: string) => {
    if (getChatSession(libraryChatOwner, id).getSnapshot().busy)
      throw new Error("请先停止回答");
    if (!forgetLibraryChatDraft(id))
      await api.deleteChatSession(libraryChatOwner, id);
    forgetLibraryChatSession(id);
    prompts.delete(id);
    request.current?.abort();
    setSessions((items) => items.filter((item) => item.id !== id));
  };

  return (
    <aside
      ref={pane}
      className="library-agent-pane"
      aria-label="书库 Agent 对话"
      style={
        width
          ? ({
              "--library-agent-width": `${clampWidth(width)}px`,
            } as CSSProperties)
          : undefined
      }
    >
      {onWidthChange && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整书库 Agent 宽度"
          aria-valuemin={280}
          aria-valuemax={780}
          aria-valuenow={width}
          tabIndex={0}
          className="paper-detail-resizer"
          onPointerDown={(event) => {
            const start = pane.current?.getBoundingClientRect().width ?? 360;
            let next = start;
            dragHorizontally(
              event,
              (dx) => {
                next = clampWidth(start - dx);
                pane.current?.style.setProperty(
                  "--library-agent-width",
                  `${next}px`,
                );
              },
              () => onWidthChange(next),
            );
          }}
          onKeyDown={(event) => {
            const dx = { ArrowLeft: resizeStep, ArrowRight: -resizeStep }[
              event.key
            ];
            if (!dx) return;
            event.preventDefault();
            onWidthChange(
              clampWidth(
                (pane.current?.getBoundingClientRect().width ?? 360) + dx,
              ),
            );
          }}
        />
      )}
      <header className="library-agent-heading">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <Bot className="size-4" /> 书库 Agent
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="关闭书库 Agent"
          onClick={onClose}
        >
          <X />
        </Button>
      </header>
      {loading ? (
        <div className="library-agent-empty" role="status">
          <LoaderCircle className="size-4 animate-spin" />
          正在加载对话…
        </div>
      ) : (
        <>
          {error && (
            <div className="library-agent-empty" role="alert">
              {error}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refresh()}
              >
                重新加载
              </Button>
            </div>
          )}
          {(current || scope.documentIds.length > 0) && (
            <div className="library-agent-session">
              <SessionPicker
                documentId={libraryChatOwner}
                sessions={visible}
                current={current}
                provider={provider}
                onCreate={create}
                createDisabled={!scope.documentIds.length}
                onChange={select}
                onRefresh={refresh}
                onRename={rename}
                onDelete={remove}
              />
            </div>
          )}
          {current ? (
            <LibraryConversation
              key={current.id}
              item={current}
              provider={provider}
              onSettings={onSettings}
              onRefresh={refresh}
            />
          ) : !scope.documentIds.length && !error ? (
            <p className="library-agent-empty">当前分类没有可供提问的论文</p>
          ) : null}
        </>
      )}
    </aside>
  );
}

function LibraryConversation({
  item,
  provider,
  onSettings,
  onRefresh,
}: {
  item: LibraryChatSession;
  provider: string;
  onSettings: () => void;
  onRefresh: () => Promise<void>;
}) {
  const modelSaving = useReaderStore((state) => state.aiModelSaving);
  const session = getChatSession(libraryChatOwner, item.id);
  const busy = useSyncExternalStore(
    session.subscribe,
    () => session.getSnapshot().busy,
  );
  const loaded = useSyncExternalStore(
    session.subscribe,
    () => session.getSnapshot().loaded,
  );
  const [prompt, setPrompt] = useState(() => prompts.get(item.id) ?? "");
  const [scopeOpen, setScopeOpen] = useState(false);

  useEffect(() => {
    session.activate();
    if (!session.getSnapshot().loaded) void session.load();
  }, [session]);

  const updatePrompt = (value: string) => {
    if (value) prompts.set(item.id, value);
    else prompts.delete(item.id);
    setPrompt(value);
  };
  const available = !!provider && loaded && !modelSaving && !busy;
  const send = async (text = prompt) => {
    if (!available || session.getSnapshot().busy || !text.trim()) return;
    updatePrompt("");
    try {
      await session.send({
        provider,
        prompt: text,
        context: "",
        references: [],
        attachments: [],
      });
      await onRefresh();
    } catch (failure) {
      if (!prompts.has(item.id)) updatePrompt(text);
      toast.error((failure as Error).message);
    }
  };
  return (
    <>
      <div className="library-agent-scope">
        <Popover open={scopeOpen} onOpenChange={setScopeOpen}>
          <PopoverTrigger
            render={<Button variant="ghost" size="sm" className="max-w-full" />}
          >
            <Folder className="shrink-0" />
            <span className="min-w-0 truncate">{item.scope.category}</span>
            <span className="shrink-0 text-muted-foreground">
              {item.scope.documentIds.length} 篇
            </span>
            <ChevronDown className="shrink-0" />
          </PopoverTrigger>
          <PopoverContent
            className="max-h-80 w-80 overflow-y-auto"
            align="start"
          >
            <PopoverTitle className="mb-2 text-sm font-medium">
              本会话的论文范围
            </PopoverTitle>
            {scopeOpen && <ScopePapers ids={item.scope.documentIds} />}
          </PopoverContent>
        </Popover>
      </div>
      <AssistantPanel
        session={session}
        onRegenerate={() =>
          void session
            .regenerate(provider)
            .catch((error) => toast.error(error.message))
        }
        regenerateDisabled={!available}
        extras={() => null}
        references={() => null}
        renderAnswer={(message, content) => (
          <LibraryAnswer message={message} sessionId={item.id}>
            {content}
          </LibraryAnswer>
        )}
        renderPendingAnswer={(answer, content) => (
          <LiveLibraryAnswer sources={answer.readSources} sessionId={item.id}>
            {content}
          </LiveLibraryAnswer>
        )}
        empty={
          <div className="library-agent-empty">
            {[
              "梳理这些论文的研究路线与主要分歧",
              "比较各篇论文的方法、实验设置和局限",
            ].map((text) => (
              <Button
                key={text}
                size="sm"
                variant="outline"
                className="h-auto whitespace-normal text-left"
                disabled={!available}
                onClick={() => void send(text)}
              >
                {text}
              </Button>
            ))}
          </div>
        }
      />
      <div className="chat-compose">
        <Textarea
          value={prompt}
          aria-label="向书库 Agent 提问"
          placeholder="比较论文、梳理思路、撰写综述…"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(event) => updatePrompt(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.altKey &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault();
              if (!event.repeat) void send();
            }
          }}
        />
        <div className="compose-footer">
          <ModelSelector disabled={busy} onSettings={onSettings} />
          {busy ? (
            <Button
              size="icon-sm"
              variant="secondary"
              aria-label="停止回答"
              onClick={() => session.cancel()}
            >
              <Square className="size-3" />
            </Button>
          ) : (
            <Button
              size="icon-sm"
              aria-label="发送问题"
              disabled={!available || !prompt.trim()}
              onClick={() => void send()}
            >
              <Send className="size-3.5" />
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

function ScopePapers({ ids }: { ids: string[] }) {
  const documents = useReaderStore((state) => state.documents);
  const titles = new Map(documents.map((doc) => [doc.id, doc.title]));
  return ids.map((id) => (
    <div key={id} className="py-2 text-sm break-words">
      {titles.get(id) ?? "已移除的论文"}
    </div>
  ));
}
