import { useRef, useState } from "react";
import { SearchInput } from "../SearchInput";
import { ArrowUp, AtSign, Check, Square, X } from "lucide-react";
import type { Document, DocumentChatSession, LibraryMode, WorkPermission } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { Textarea } from "@neoread/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { LibraryIcon, libraryModes } from "../LibraryModeSwitcher";
import { t } from "../i18n";
import { ModelSelector } from "../ModelSelector";
import { AddChatFiles, ChatFileList } from "../chat/ChatFiles";
import { chatFileInput, type ChatFile } from "../chat/chat-files";
import { WorkspacePermissionPicker } from "../chat/WorkspacePermissionPicker";
import { pickedStyle } from "../picked";

export interface WorkbenchDraft {
  /** A selection only. Never persist trust in a draft. */
  workPermission?: WorkPermission;
  files?: ChatFile[];
  prompt: string;
  documentIds: string[];
}

export type WorkbenchSuggestion = { title: string };

export function WorkbenchScopePicker({
  value,
  onChange,
  disabled,
}: {
  value: LibraryMode[];
  onChange: (value: LibraryMode[]) => void;
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      multiple
      variant="outline"
      size="sm"
      value={value}
      onValueChange={(next) => {
        const libraries = next.filter(
          (library): library is LibraryMode =>
            library === "books" || library === "papers",
        );
        if (libraries.length) onChange(libraries);
      }}
      aria-label={t("资料库范围")}
    >
      {(["books", "papers"] as const).map((library) => (
        <ToggleGroupItem
          key={library}
          value={library}
          disabled={disabled}
          className={`${pickedStyle} rounded-full`}
          aria-label={libraryModes[library].label}
        >
          <LibraryIcon library={library} />
          {libraryModes[library].short}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function WorkbenchComposer({
  documents,
  libraries,
  draft,
  onChange,
  canSend,
  busy,
  onSend,
  onSendInstruction,
  onCancel,
  workSession,
  draftPermission,
  onPermissionChange,
  onSettings,
  placeholder,
  suggestions,
  modelOutside = false,
}: {
  documents: Document[];
  /** The libraries the workbench reads: the one the user is in. */
  libraries: LibraryMode[];
  draft: WorkbenchDraft;
  onChange: (draft: WorkbenchDraft) => void;
  canSend: boolean;
  busy: boolean;
  onSend: () => void;
  onSendInstruction?: () => void;
  onCancel?: () => void;
  draftPermission?: WorkPermission;
  workSession?: DocumentChatSession;
  onPermissionChange?: (value: WorkPermission, trustedDirectory?: string) => void;
  onSettings: () => void;
  placeholder: string;
  /**
   * Shown in turn as the placeholder while the prompt is empty and unfocused;
   * Tab fills in the one shown.
   */
  suggestions?: WorkbenchSuggestion[];
  /** The new-task page shows the model beside the workspace instead. */
  modelOutside?: boolean;
}) {
  const [chooserOpen, setChooserOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const compositionEndedAt = useRef<number>(-Infinity);
  const [focused, setFocused] = useState(false);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const suggestion = suggestions?.length
    ? suggestions[suggestionIndex % suggestions.length]
    : undefined;
  const selectedIds = new Set(draft.documentIds);
  const selectedDocuments = new Map<string, Document>();
  const matches: Document[] = [];
  const terms = chooserOpen
    ? query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    : [];
  if (chooserOpen || selectedIds.size) {
    for (const document of documents) {
      if (selectedIds.has(document.id))
        selectedDocuments.set(document.id, document);
      if (
        !chooserOpen ||
        document.deletedAt ||
        !libraries.includes(document.library)
      )
        continue;
      if (terms.length) {
        const text =
          `${document.title} ${document.author} ${document.tags.join(" ")}`.toLocaleLowerCase();
        if (!terms.every((term) => text.includes(term))) continue;
      }
      matches.push(document);
    }
  }
  const toggleDocument = (id: string) => {
    const documentIds = selectedIds.has(id)
      ? draft.documentIds.filter((selected) => selected !== id)
      : [...draft.documentIds, id];
    onChange({ ...draft, documentIds });
  };
  const files = draft.files ?? [];
  const fileInput = chatFileInput(
    files,
    (next) => onChange({ ...draft, files: next }),
    busy,
  );
  const hasPrompt = !!draft.prompt.trim() || files.length > 0;
  const sendable = canSend && !busy && hasPrompt;
  const enterAction =
    hasPrompt && (busy ? onSendInstruction : sendable ? onSend : undefined);

  return (
    <div className="chat-compose workbench-compose">
      {selectedIds.size > 0 && (
        <ul aria-label={t("已指定文档")} className="flex flex-wrap gap-1.5">
          {Array.from(selectedIds, (id) => {
            const document = selectedDocuments.get(id);
            const available =
              document &&
              !document.deletedAt &&
              libraries.includes(document.library);
            const title = document?.title || t("已移除文档");
            return (
              <li key={id} className="min-w-0 max-w-full">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  className="max-w-full rounded-full"
                  aria-label={t("移除《{{title}}》", { title })}
                  disabled={busy}
                  onClick={() => toggleDocument(id)}
                >
                  {available && <LibraryIcon library={document.library} />}
                  <span className="truncate">
                    {title}
                    {document && !available && t("（不可用）")}
                  </span>
                  <X />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <ChatFileList
        items={files}
        remove={
          busy
            ? undefined
            : (id) =>
                onChange({
                  ...draft,
                  files: files.filter((item) => item.id !== id),
                })
        }
      />
      <div className="workbench-compose-input">
        <Textarea
          rows={2}
          onPaste={fileInput.onPaste}
          value={draft.prompt}
          aria-label={t("输入消息")}
          placeholder={suggestion?.title ?? placeholder}
          data-suggesting={suggestion ? true : undefined}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) =>
            onChange({ ...draft, prompt: event.target.value })
          }
          onCompositionEnd={(event) => {
            compositionEndedAt.current = event.timeStamp;
          }}
          onKeyDown={(event) => {
            if (
              suggestion &&
              event.key === "Tab" &&
              !event.shiftKey &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.nativeEvent.isComposing &&
              !draft.prompt
            ) {
              event.preventDefault();
              // Documents picked with @ stay; the suggestion only fills the text.
              onChange({ ...draft, prompt: suggestion.title });
              return;
            }
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              // Safari can report the IME confirmation Enter after compositionend.
              event.timeStamp - compositionEndedAt.current >= 16 &&
              !event.defaultPrevented &&
              enterAction
            ) {
              event.preventDefault();
              if (!event.repeat) enterAction();
            } else if (
              suggestion &&
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !draft.prompt
            ) {
              // Enter neither sends the suggestion nor hides it behind a newline.
              event.preventDefault();
            }
          }}
          className="w-full"
        />
        {suggestion && !draft.prompt && (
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
      <div className="compose-footer workbench-compose-footer">
        <div className="workbench-compose-tools flex min-w-0 items-center gap-1.5">
          <AddChatFiles add={fileInput.add} disabled={busy} />
          <Popover
            open={chooserOpen}
            onOpenChange={(open) => {
              setChooserOpen(open);
              if (!open) setQuery("");
            }}
          >
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-full"
                  aria-label={t("指定文档")}
                  title={t("指定书或论文（可选）")}
                  disabled={busy}
                />
              }
            >
              <AtSign />
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="start"
              initialFocus={search}
              className="w-72 max-w-[calc(100vw-2rem)]"
            >
              <PopoverTitle>{t("指定文档（可选）")}</PopoverTitle>
              <SearchInput
                ref={search}
                icon
                aria-label={t("搜索文档")}
                placeholder={t("搜索标题、作者或标签")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onClear={() => setQuery("")}
              />
              {matches.length ? (
                <div
                  className="grid max-h-52 gap-0.5 overflow-y-auto"
                  role="group"
                  aria-label={t("可选文档")}
                >
                  {matches.map((document) => (
                    <Button
                      key={document.id}
                      type="button"
                      variant="ghost"
                      className="h-auto min-h-8 min-w-0 justify-start px-2 py-1 text-left font-normal"
                      aria-pressed={selectedIds.has(document.id)}
                      disabled={busy}
                      onClick={() => toggleDocument(document.id)}
                    >
                      <LibraryIcon library={document.library} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{document.title}</span>
                        {document.author && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {document.author}
                          </span>
                        )}
                      </span>
                      {selectedIds.has(document.id) && (
                        <Check className="text-picked!" />
                      )}
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground" role="status">
                  {terms.length
                    ? t("没有匹配的文档")
                    : t("当前资料库中没有文档")}
                </p>
              )}
            </PopoverContent>
          </Popover>
          {draftPermission && (
            <WorkspacePermissionPicker
              draft
              value={draftPermission}
              directory=""
              disabled={busy}
              onChange={(workPermission) => onChange({ ...draft, workPermission })}
            />
          )}
          {workSession?.workDirectory && onPermissionChange && (
            <WorkspacePermissionPicker
              key={`${workSession.id}:${workSession.workDirectory}`}
              directory={workSession.workDirectory}
              value={workSession.workPermission}
              disabled={busy}
              onChange={onPermissionChange}
            />
          )}
        </div>
        <div className="workbench-compose-actions ml-auto flex min-w-0 items-center gap-1">
          {!modelOutside && (
            <ModelSelector disabled={busy} onSettings={onSettings} />
          )}
          {busy && onCancel ? (
            <Button
              type="button"
              size="icon-sm"
              className="shrink-0 rounded-full"
              aria-label={t("停止生成")}
              onClick={onCancel}
            >
              <Square />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              className="shrink-0 rounded-full"
              aria-label={t("发送")}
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
