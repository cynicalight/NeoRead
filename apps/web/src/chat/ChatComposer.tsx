import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ArrowUp, AtSign, Square } from "lucide-react";
import type { Document, DocumentChatSession, WorkPermission } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { t } from "../i18n";
import { useReaderStore } from "../store";
import { ModelSelector } from "../ModelSelector";
import { AddChatFiles, ChatFileList } from "./ChatFiles";
import { chatFileInput } from "./chat-files";
import { WorkspacePermissionPicker, WorkspacePicker } from "./WorkspacePermissionPicker";
import { ChatCommandInput } from "./ChatCommandInput";
import type { ChatDraft } from "./chat-draft";
import {
  COMPOSER_RESIZE_STEP,
  MIN_COMPOSER_HEIGHT,
  availableComposerMaxHeight,
  clampComposerHeight,
  dragVertically,
  maxComposerHeight,
  normalizeSavedComposerHeight,
} from "./composer-height";

export type WorkbenchSuggestion = { title: string };

export function ChatComposer({
  documents, draft, onChange, canSend, busy, onSend, onSendInstruction, onCancel,
  session, workspaceId, draftPermission, onRefresh, onPrepare, onNew, onExit, onSettings, placeholder,
  suggestions, modelOutside = false, reader,
}: {
  documents: Document[];
  draft: ChatDraft;
  onChange: (draft: ChatDraft) => void;
  canSend: boolean;
  busy: boolean;
  onSend: () => void;
  onSendInstruction?: () => void;
  onCancel?: () => void;
  draftPermission?: WorkPermission;
  session?: DocumentChatSession;
  workspaceId?: string;
  onRefresh: () => Promise<void>;
  onPrepare?: () => Promise<DocumentChatSession>;
  onNew: () => void;
  onExit: () => void;
  onSettings: () => void;
  placeholder?: string;
  suggestions?: WorkbenchSuggestion[];
  modelOutside?: boolean;
  reader?: {
    documentId: string;
    inputRef: RefObject<HTMLTextAreaElement | null>;
    selections: ReactNode;
    figureCount: number;
  };
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composeRef = useRef<HTMLDivElement>(null);
  const resizerRef = useRef<HTMLButtonElement>(null);
  const endDrag = useRef<(() => void) | undefined>(undefined);
  const settingKey = reader ? "readerComposerHeight" : "workbenchComposerHeight";
  const savedHeight = useReaderStore((state) => state.theme[settingKey]);
  const textareaRef = reader?.inputRef ?? inputRef;
  const fallbackHeight = reader ? 36 : 48;
  const [maxHeight, setMaxHeight] = useState<number>(() =>
    maxComposerHeight(
      typeof window !== "undefined" ? window.innerHeight : undefined,
    ),
  );
  const computeMaxHeight = useCallback(
    () =>
      availableComposerMaxHeight(
        composeRef.current,
        textareaRef.current,
        typeof window !== "undefined" ? window.innerHeight : undefined,
      ),
    [textareaRef],
  );
  useLayoutEffect(() => {
    const syncMax = () => setMaxHeight(computeMaxHeight());
    syncMax();
    const compose = composeRef.current;
    const panel = compose?.closest<HTMLElement>(
      ".workbench-quick-chat, .workbench-island, .ai-panel, .chat-panel",
    );
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(syncMax)
        : undefined;
    if (panel) observer?.observe(panel);
    if (compose) observer?.observe(compose);
    window.addEventListener("resize", syncMax);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncMax);
    };
  }, [
    computeMaxHeight,
    draft.files?.length,
    draft.skill,
    reader?.figureCount,
    Boolean(reader?.selections),
  ]);
  useLayoutEffect(() => () => endDrag.current?.(), []);
  const composerHeight = normalizeSavedComposerHeight(savedHeight, maxHeight);
  const measureHeight = () => {
    const el = textareaRef.current;
    const measured =
      el?.offsetHeight ||
      el?.clientHeight ||
      el?.getBoundingClientRect().height ||
      0;
    return measured > 0 ? measured : (composerHeight ?? fallbackHeight);
  };
  const applyHeight = (next: number | undefined, limit?: number) => {
    const compose = composeRef.current;
    if (compose) {
      if (limit !== undefined) {
        compose.style.setProperty("--compose-textarea-max-height", `${limit}px`);
      }
      if (next === undefined) {
        delete compose.dataset.resized;
        compose.style.removeProperty("--compose-textarea-height");
      } else {
        compose.dataset.resized = "";
        compose.style.setProperty("--compose-textarea-height", `${next}px`);
      }
    }
    resizerRef.current?.setAttribute(
      "aria-valuenow",
      String(next ?? fallbackHeight),
    );
  };
  const commitHeight = (next: number | undefined) => {
    useReaderStore.getState().setTheme({ [settingKey]: next });
  };
  const [focused, setFocused] = useState(false);
  const [workspaceSaving, setWorkspaceSaving] = useState(false);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const suggestion = suggestions?.length ? suggestions[suggestionIndex % suggestions.length] : undefined;
  const mention = useRef<() => void>(null);
  const files = draft.files ?? [];
  const tooManyFiles = (reader?.figureCount ?? 0) + files.length > 4;
  const fileInput = chatFileInput(files, (next) => onChange({ ...draft, files: next }), busy, reader?.figureCount);
  const hasPrompt = !!draft.prompt.trim() || !!files.length || !!reader?.figureCount;
  const sendable = canSend && !busy && !workspaceSaving && hasPrompt && !tooManyFiles;
  return (
    <div
      ref={composeRef}
      className={reader ? "chat-compose" : "chat-compose workbench-compose"}
      data-tour={reader ? "compose" : undefined}
      data-resized={composerHeight !== undefined ? "" : undefined}
      style={
        composerHeight !== undefined
          ? ({
              "--compose-textarea-height": `${composerHeight}px`,
              "--compose-textarea-max-height": `${maxHeight}px`,
            } as CSSProperties)
          : ({
              "--compose-textarea-max-height": `${maxHeight}px`,
            } as CSSProperties)
      }
      onPaste={fileInput.onPaste}
    >
      <Button
        ref={resizerRef}
        type="button"
        variant="ghost"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("调整输入框高度")}
        aria-valuemin={MIN_COMPOSER_HEIGHT}
        aria-valuemax={maxHeight}
        aria-valuenow={composerHeight ?? fallbackHeight}
        title={t("拖动调整输入框高度，双击恢复默认")}
        className="chat-compose-resizer"
        onPointerDown={(event) => {
          endDrag.current?.();
          const limit = computeMaxHeight();
          setMaxHeight(limit);
          const start = clampComposerHeight(measureHeight(), undefined, limit);
          let latest = start;
          let moved = false;
          endDrag.current = dragVertically(
            event,
            (dy) => {
              if (!moved && Math.abs(dy) < 2) return;
              moved = true;
              latest = clampComposerHeight(start - dy, undefined, limit);
              applyHeight(latest, limit);
            },
            () => {
              endDrag.current = undefined;
              if (moved) commitHeight(latest);
            },
          );
        }}
        onDoubleClick={() => {
          endDrag.current?.();
          applyHeight(undefined);
          commitHeight(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            applyHeight(undefined);
            commitHeight(undefined);
            return;
          }
          const limit = computeMaxHeight();
          setMaxHeight(limit);
          const current = clampComposerHeight(measureHeight(), undefined, limit);
          const next =
            event.key === "ArrowUp"
              ? clampComposerHeight(
                  current + COMPOSER_RESIZE_STEP,
                  undefined,
                  limit,
                )
              : event.key === "ArrowDown"
                ? clampComposerHeight(
                    current - COMPOSER_RESIZE_STEP,
                    undefined,
                    limit,
                  )
                : event.key === "Home"
                  ? MIN_COMPOSER_HEIGHT
                  : event.key === "End"
                    ? limit
                    : undefined;
          if (next === undefined) return;
          event.preventDefault();
          applyHeight(next, limit);
          commitHeight(next);
        }}
      />
      <div className="max-h-[26vh] space-y-1 overflow-y-auto [scrollbar-width:none]">
        {tooManyFiles && <p role="alert" className="text-xs text-destructive">{t("每次最多添加 4 个附件。")}</p>}
        {reader?.selections}
        <ChatFileList items={files} remove={busy ? undefined : (id) => onChange({
          ...draft, files: files.filter((item) => item.id !== id),
        })} />
      </div>
      <div className="workbench-compose-input">
        <ChatCommandInput
          key={session?.id}
          inputRef={reader?.inputRef ?? inputRef}
          documentId={reader?.documentId ?? ""}
          documents={documents}
          mentionRef={mention}
          sessionId={session?.id}
          workspaceId={workspaceId}
          value={draft.prompt}
          label={reader ? undefined : t("输入消息")}
          placeholder={placeholder}
          suggestion={suggestion?.title}
          onFocusChange={suggestion ? setFocused : undefined}
          onChange={(prompt) => onChange({ ...draft, prompt })}
          skill={draft.skill}
          onSkillChange={(skill) => onChange({ ...draft, skill })}
          onChooseSkill={(skill) => onChange({ ...draft, prompt: "", skill })}
          onNew={onNew}
          onExit={onExit}
          onSend={() => {
            if (busy && draft.prompt.trim()) onSendInstruction?.();
            else if (sendable) onSend();
          }}
        />
        {suggestion && !draft.skill && !draft.prompt && (
          // The textarea keeps the text as its placeholder for assistive
          // technology; this copy only draws it so it can fade between turns.
          <span
            className="workbench-compose-suggestion"
            aria-hidden="true"
            data-paused={focused || undefined}
            onAnimationIteration={() =>
              setSuggestionIndex((index) => index + 1)
            }
          >
            <span className="truncate">{suggestion.title}</span>
            {focused && <kbd>Tab</kbd>}
          </span>
        )}
      </div>
      <div className={reader ? "compose-footer flex-wrap" : "compose-footer workbench-compose-footer"}>
        <div className="workbench-compose-tools flex min-w-0 flex-wrap items-center gap-0.5">
          <AddChatFiles add={fileInput.add} disabled={busy} />
          <Button type="button" variant="ghost" size="icon-sm" className="rounded-full"
            aria-label={t("提及文档")} title={t("提及文档")} onClick={() => mention.current?.()}>
            <AtSign />
          </Button>
          {draftPermission && (
            <WorkspacePermissionPicker draft session={{ workPermission: draftPermission }} disabled={busy}
              onChange={({ workPermission }) => onChange({ ...draft, workPermission })} />
          )}
          {session && !session.automation ? (
            <WorkspacePicker key={session.id} session={session} disabled={busy || workspaceSaving}
              onSaving={setWorkspaceSaving} onRefresh={onRefresh} />
          ) : !session && onPrepare ? (
            <WorkspacePicker disabled={busy || workspaceSaving} onPrepare={onPrepare}
              onSaving={setWorkspaceSaving} onRefresh={onRefresh} />
          ) : null}
        </div>
        <div className="workbench-compose-actions ml-auto flex min-w-0 items-center gap-1">
          {!modelOutside && (
            <ModelSelector disabled={busy} onSettings={onSettings} />
          )}
          {reader && busy && onSendInstruction && (
            <Button type="button" size="icon-sm" className="shrink-0 rounded-full"
              aria-label={t("发送补充指令")} title={t("发送补充指令")}
              disabled={!draft.prompt.trim()} onClick={onSendInstruction}>
              <ArrowUp />
            </Button>
          )}
          {busy && onCancel ? (
            <Button
              type="button"
              size="icon-sm"
              className="shrink-0 rounded-full"
              aria-label={reader ? t("停止回答") : t("停止生成")}
              onClick={onCancel}
            >
              <Square />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              className="shrink-0 rounded-full"
              aria-label={reader ? t("发送问题") : t("发送")}
              disabled={!sendable}
              onClick={onSend}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
