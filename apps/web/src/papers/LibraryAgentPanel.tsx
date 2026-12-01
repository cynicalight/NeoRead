import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { CornerDownLeft, Globe, History, ListFilter, Send, Square, X } from "lucide-react";
import type {
  Document,
  LibraryChatScope,
  PaperLibraryPreferences,
  TagBoard,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { toast } from "sonner";
import { AssistantPanel } from "../chat/AssistantPanel";
import {
  answerNoteTargets,
  appendAnswerToPaperNote,
  downloadAnswerMarkdown,
  formatAnswerWithNeoReadLinks,
} from "../chat/answer-export";
import { contextWindowSummary, formatCompactTokens } from "../chat/context-meter";
import { ChatCommandInput } from "../chat/ChatCommandInput";
import { useMentionPicker } from "../chat/MentionPicker";
import { SessionPicker } from "../chat/SessionPicker";
import { sameLibraryScope } from "../chat/library-chat-drafts";
import { useLibraryChat } from "../chat/useLibraryChat";
import { webSearchEnabled } from "../chat/web-search";
import { useLibraryPanelWidth } from "../DetailSheet";
import { ModelSelector } from "../ModelSelector";
import { refreshAIConfig, useReaderStore } from "../store";
import { savePaperPreferences } from "./actions";
import { LibrarySources, LiveLibrarySources } from "./LibrarySources";
import { LibrarySessionManagerDialog } from "./LibrarySessionManagerDialog";
import type { PaperView } from "./model";
import { emptyLibraryComposer, useLibraryComposers, usePaperUI } from "./state";

const allPapers: LibraryChatScope = { mode: "all" };

function scopeForView(
  view: PaperView,
  query: string,
  tagFilter: Pick<TagBoard, "match" | "tags">,
  prefs: PaperLibraryPreferences | undefined,
  visible: Document[],
  picked: Set<string> | null,
): LibraryChatScope {
  const folder = view.startsWith("folder:") ? view.slice(7) : undefined;
  const smartCategoryId = view.startsWith("smart:") ? view.slice(6) : undefined;
  const tag = view.startsWith("tag:") ? view.slice(4) : undefined;
  // Search, OR filters, non-recursive folders and built-in views cannot be
  // expressed as the server's folder/smart-category/tag intersection.
  if (
    picked?.size ||
    query.trim() ||
    (tagFilter.match === "any" && tagFilter.tags.length > 1) ||
    (folder && prefs?.subcategoryItems === false) ||
    (!folder && !smartCategoryId && !tag && view !== "all")
  ) {
    const documentIds = picked?.size
      ? [...picked]
      : visible.map((doc) => doc.id);
    return { mode: "custom", documentIds };
  }
  const tags = [...new Set(tag ? [tag, ...tagFilter.tags] : tagFilter.tags)];
  if (!folder && !smartCategoryId && !tags.length) return allPapers;
  const smart = prefs?.smartCategories?.find(
    (item) => item.id === smartCategoryId,
  );
  const label = [
    folder && `分类：${folder}`,
    smartCategoryId && `智能分类：${smart?.name ?? smartCategoryId}`,
    ...tags.map((item) => `#${item}`),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    mode: "filtered",
    ...(folder && { folder }),
    ...(smartCategoryId && { smartCategoryId }),
    ...(tags.length > 0 && { tags }),
    label: Array.from(label).slice(0, 256).join(""),
  };
}

function scopeLabel(scope: LibraryChatScope) {
  if (scope.mode === "all") return "全部论文";
  if (scope.label) return scope.label;
  if (scope.mode === "custom")
    return `${scope.documentIds?.length ?? 0} 篇论文`;
  return (
    [
      scope.folder && `分类：${scope.folder}`,
      scope.smartCategoryId && "智能分类",
      ...(scope.tags ?? []).map((tag) => `#${tag}`),
    ]
      .filter(Boolean)
      .join(" · ") || "当前筛选"
  );
}

const showError = (error: Error) => {
  if (error.name !== "AbortError") toast.error(error.message);
};

export default function LibraryAgentPanel({
  documents,
  visible,
  onSettings,
}: {
  documents: Document[];
  visible: Document[];
  onSettings?: () => void;
}) {
  const { view, query, tagFilter, picking, picked, setAgentOpen } =
    usePaperUI();
  const preferences = useReaderStore((s) => s.libraryPreferences.papers);
  const config = useReaderStore((s) => s.aiConfig);
  const modelSaving = useReaderStore((s) => s.aiModelSaving);
  useEffect(() => {
    if (!useReaderStore.getState().aiConfig)
      void refreshAIConfig().catch(showError);
  }, []);
  const viewScope = useMemo(
    () =>
      scopeForView(
        view,
        query,
        tagFilter,
        preferences,
        visible,
        picking ? picked : null,
      ),
    [view, query, tagFilter, preferences, visible, picking, picked],
  );
  const library = useLibraryChat(viewScope);
  const { session, current, composerKey } = library;
  const sessionProvider = library.isDraft ? undefined : current.provider;
  const provider = sessionProvider ?? config?.primary ?? "";
  const streaming = useSyncExternalStore(
    session.subscribe,
    () => session.getSnapshot().busy,
  );
  const loaded = useSyncExternalStore(
    session.subscribe,
    () => session.getSnapshot().loaded,
  );
  const messages = useSyncExternalStore(
    session.subscribe,
    () => session.getSnapshot().messages,
  );
  const contextLimit = useReaderStore((s) => s.theme.documentContextTokens);
  const contextMeter = useMemo(
    () => contextWindowSummary(messages, contextLimit),
    [messages, contextLimit],
  );
  const busy = library.creating || streaming;
  const disabled = busy || modelSaving || library.updatingScope;
  const { width, handle } = useLibraryPanelWidth(
    preferences?.agentWidth ?? 400,
    (agentWidth) =>
      void savePaperPreferences((prefs) => ({ ...prefs, agentWidth })),
    "AI 助手",
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composer =
    useLibraryComposers((state) => state.composers[composerKey]) ??
    emptyLibraryComposer;
  const { editComposer, clearComposer } = useLibraryComposers.getState();
  const { prompt, mentions, skill } = composer;
  const canSend = !disabled && loaded && !!provider && !!prompt.trim();
  const setPrompt = (prompt: string) => editComposer(composerKey, { prompt });
  const mentionProps = useMentionPicker({
    inputRef,
    value: prompt,
    onChange: setPrompt,
    mentions,
    onMentionsChange: (mentions) => editComposer(composerKey, { mentions }),
    documents,
    preferences,
  });
  const available = webSearchEnabled(provider, config?.webSearch);
  const [search, setSearch] = useState(true);
  const [managerOpen, setManagerOpen] = useState(false);
  const [steering, setSteering] = useState(false);
  const steer = () => {
    const trimmed = prompt.trim();
    if (!streaming || !trimmed || steering || !session.canSteer) return;
    setSteering(true);
    void session
      .steer(trimmed)
      .then(() => {
        setPrompt("");
        toast.success("已注入纠偏指令");
      })
      .catch(showError)
      .finally(() => setSteering(false));
  };
  const send = () => {
    if (!canSend) return;
    void library
      .send(
        {
          question: prompt.trim(),
          mentions,
          provider,
          skill,
          webSearch: available && search,
          effort: config?.efforts?.[provider]?.[config.models[provider] ?? ""],
        },
        () => {
          if (
            useLibraryComposers.getState().composers[composerKey] === composer
          )
            clearComposer(composerKey);
        },
      )
      .catch(showError);
  };
  const scope = current.scope;
  const changeScope = (next: LibraryChatScope) =>
    void library.updateScope(next).catch(showError);
  return (
    <aside
      id="library-agent-panel"
      aria-label="论文库 AI 助手"
      className="library-agent-panel"
      style={{ width }}
    >
      {handle}
      <div className="flex items-center gap-1 px-3 pt-2">
        <SessionPicker
          sessions={library.sessions}
          current={current}
          onChange={library.select}
          onCreate={library.newDraft}
          onRename={library.rename}
          onDelete={library.remove}
        />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="管理全部书库会话"
          title="管理全部书库会话"
          onClick={() => setManagerOpen(true)}
        >
          <History />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="关闭 AI 助手"
          onClick={() => setAgentOpen(false)}
        >
          <X />
        </Button>
      </div>
      <LibrarySessionManagerDialog
        open={managerOpen}
        onOpenChange={setManagerOpen}
        sessions={library.sessions}
        currentId={current.id}
        documents={documents}
        onSelect={library.select}
        onDeleteMany={async (ids) => {
          for (const id of ids) await library.remove(id);
        }}
      />
      <div
        className="flex min-w-0 items-center gap-1 px-3 py-1.5 text-xs text-muted-foreground"
        aria-label="对话范围"
      >
        <ListFilter className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate" title={scopeLabel(scope)}>
          {scopeLabel(scope)}
        </span>
        {scope.mode !== "all" && (
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={disabled}
            aria-label="切换到全部论文"
            title="切换到全部论文"
            onClick={() => changeScope(allPapers)}
          >
            <X />
          </Button>
        )}
        {viewScope.mode !== "all" && !sameLibraryScope(viewScope, scope) && (
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => changeScope(viewScope)}
            title={scopeLabel(viewScope)}
          >
            使用当前筛选
          </Button>
        )}
      </div>
      {library.error && (
        <div role="alert" className="px-3 text-xs text-destructive">
          {library.error}
          <Button
            variant="link"
            size="sm"
            onClick={() => void library.refresh().catch(showError)}
          >
            重试
          </Button>
        </div>
      )}
      <AssistantPanel
        key={session.sessionId ?? composerKey}
        session={session}
        empty={
          <p className="py-4 text-center text-sm text-muted-foreground">
            输入问题，使用 @ 引用论文或分类，使用 # 引用标签
          </p>
        }
        references={(message) => <LibrarySources message={message} />}
        extras={() => null}
        renderAnswer={(message, content) => (
          <LibrarySources message={message}>{content}</LibrarySources>
        )}
        renderPendingAnswer={(answer, content) => (
          <LiveLibrarySources
            sessionId={session.sessionId}
            sources={answer.readSources}
          >
            {content}
          </LiveLibrarySources>
        )}
        onRegenerate={() => void session.regenerate(provider).catch(showError)}
        onSaveToNote={async (message, documentId) => {
          const targetId =
            documentId ||
            answerNoteTargets(message, documents, scope.documentIds)[0]?.id;
          if (!targetId) {
            toast.error("未找到可保存笔记的目标论文");
            return;
          }
          try {
            const markdown = formatAnswerWithNeoReadLinks(message.content, {
              references: message.references,
              webSources: message.webSources,
              documents,
            });
            await appendAnswerToPaperNote(targetId, markdown);
            const targetTitle =
              documents.find((doc) => doc.id === targetId)?.title || targetId;
            toast.success(`已追加到《${targetTitle}》笔记`);
          } catch (error) {
            showError(error as Error);
          }
        }}
        noteTargetsForMessage={(message) =>
          answerNoteTargets(message, documents, scope.documentIds)
        }
        onExportMarkdown={async (message) => {
          try {
            const markdown = formatAnswerWithNeoReadLinks(message.content, {
              references: message.references,
              webSources: message.webSources,
              documents,
            });
            await downloadAnswerMarkdown(markdown, current.title || "书库AI回答");
          } catch (error) {
            showError(error as Error);
          }
        }}
        onForkMessage={async (message) => {
          try {
            const forked = await library.fork(message.id);
            if (forked) toast.success(`已创建分支会话：${forked.title}`);
          } catch (error) {
            showError(error as Error);
          }
        }}
        onEditAndRerun={async (message, nextContent) => {
          if (!provider) {
            toast.info("请先在设置中选择 Agent SDK");
            onSettings?.();
            return;
          }
          try {
            const forked = await library.fork(message.id, {
              excludeMessage: true,
            });
            if (!forked) return;
            await library.send({
              question: nextContent,
              mentions: message.mentions ?? [],
              provider,
              skill: message.skill,
              webSearch: available && search,
              effort:
                config?.efforts?.[provider]?.[config.models[provider] ?? ""],
            });
          } catch (error) {
            showError(error as Error);
          }
        }}
        regenerateDisabled={disabled || !provider}
      />
      <div className="chat-compose">
        <ChatCommandInput
          key={composerKey}
          inputRef={inputRef}
          value={prompt}
          onChange={setPrompt}
          sessionId={library.isDraft ? undefined : current.id}
          skill={skill}
          onSkillChange={(skill) => editComposer(composerKey, { skill })}
          onNew={library.newDraft}
          onCompact={
            !library.isDraft && !busy
              ? () =>
                  void library
                    .compact()
                    .then((res) => {
                      if (!res) return;
                      toast.success(
                        `已压缩上下文：${formatCompactTokens(res.beforeTokens)} → ${formatCompactTokens(res.afterTokens)} tokens`,
                      );
                    })
                    .catch(showError)
              : undefined
          }
          onExit={() => setAgentOpen(false)}
          onSend={streaming ? steer : send}
          {...mentionProps}
        />
        <div className="compose-footer">
          <div className="flex min-w-0 items-center gap-1.5">
            <ModelSelector
              key={provider}
              sessionProvider={sessionProvider}
              disabled={busy}
              onSettings={() => onSettings?.()}
            />
            {contextMeter && (
              <span
                className={`shrink-0 text-[11px] ${
                  contextMeter.high
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-muted-foreground"
                }`}
                title={`最近一轮输入 ${formatCompactTokens(contextMeter.usedTokens)} / ${formatCompactTokens(contextMeter.limitTokens)} tokens（可用 /compact 压缩）`}
              >
                上下文 {contextMeter.percent}%
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant={available && search ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label="联网搜索"
              aria-pressed={available && search}
              disabled={!available || busy}
              title={available ? "联网搜索" : "请先在设置中配置联网搜索"}
              onClick={() => setSearch(!search)}
            >
              <Globe />
            </Button>
            {busy ? (
              <>
                {streaming && session.canSteer && prompt.trim() && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label="中途纠偏"
                    title="向当前运行注入纠偏指令"
                    disabled={steering}
                    onClick={steer}
                  >
                    <CornerDownLeft className="size-3.5" />
                    纠偏
                  </Button>
                )}
                <Button
                  size="icon-sm"
                  variant="secondary"
                  aria-label="停止回答"
                  onClick={library.stop}
                >
                  <Square />
                </Button>
              </>
            ) : (
              <Button
                size="icon-sm"
                aria-label="发送问题"
                disabled={!canSend}
                onClick={send}
              >
                <Send />
              </Button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
