import { useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowUp, AtSign, CornerDownRight, Square, Workflow, X } from "lucide-react";
import type { Document, DocumentChatSession, WorkPermission } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { t } from "../i18n";
import { ModelSelector } from "../ModelSelector";
import { AddChatFiles, ChatFileList } from "./ChatFiles";
import { chatFileInput } from "./chat-files";
import { WorkspacePermissionPicker, WorkspacePicker } from "./WorkspacePermissionPicker";
import { ChatCommandInput } from "./ChatCommandInput";
import type { ChatDraft } from "./chat-draft";
import { parseDiagramQuote } from "./answer-selection";

export type WorkbenchSuggestion = { title: string };

export function ChatComposer({
  documents, draft, onChange, canSend, busy, onSend, onSendInstruction, onCancel,
  session, draftPermission, onRefresh, onPrepare, onNew, onExit, onSettings, placeholder,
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
  const diagramQuote = draft.answerQuote ? parseDiagramQuote(draft.answerQuote) : null;
  return (
    <div className={reader ? "chat-compose" : "chat-compose workbench-compose"} data-tour={reader ? "compose" : undefined} onPaste={fileInput.onPaste}>
      <div className="max-h-[26vh] space-y-1 overflow-y-auto [scrollbar-width:none]">
        {tooManyFiles && <p role="alert" className="text-xs text-destructive">{t("每次最多添加 4 个附件。")}</p>}
        {reader?.selections}
        {draft.answerQuote && (
          <div className="quote-chips">
            <div className="live-quote-chip" data-live-quote="answer">
              <div className="live-quote-head">
                {diagramQuote ? (
                  <Workflow size={13} aria-hidden="true" />
                ) : (
                  <CornerDownRight size={13} aria-hidden="true" />
                )}
                <em className="quote-chip-label">
                  {diagramQuote
                    ? diagramQuote.language === "svg"
                      ? t("引用 SVG 图表")
                      : t("引用 Mermaid 图表")
                    : t("引用回答")}
                </em>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="size-5 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                  aria-label={t("移除回答引用")}
                  onClick={() => onChange({ ...draft, answerQuote: undefined })}
                >
                  <X />
                </Button>
              </div>
              <span className="live-quote-text" title={draft.answerQuote}>
                {diagramQuote ? diagramQuote.preview : draft.answerQuote}
              </span>
            </div>
          </div>
        )}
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
        {suggestion && !draft.skill && !draft.prompt && !draft.answerQuote && (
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
