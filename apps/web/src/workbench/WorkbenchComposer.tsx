import { useRef, useState } from "react";
import { ArrowUp, AtSign, Check, Square, X } from "lucide-react";
import type { Document, LibraryMode, WorkPermission } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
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
import { workbenchDocumentLimit } from "./composer-store";

export interface WorkbenchDraft {
  files?: ChatFile[];
  prompt: string;
  libraries: LibraryMode[];
  documentIds: string[];
}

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
  draft,
  onChange,
  canSend,
  busy,
  onSend,
  onSendInstruction,
  onCancel,
  workPermission,
  onPermissionChange,
  onSettings,
  placeholder,
}: {
  documents: Document[];
  draft: WorkbenchDraft;
  onChange: (draft: WorkbenchDraft) => void;
  canSend: boolean;
  busy: boolean;
  onSend: () => void;
  onSendInstruction?: () => void;
  onCancel?: () => void;
  workPermission?: WorkPermission;
  onPermissionChange?: (value: WorkPermission) => void;
  onSettings: () => void;
  placeholder: string;
}) {
  const [chooserOpen, setChooserOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const compositionEndedAt = useRef<number>(-Infinity);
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
        !draft.libraries.includes(document.library)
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
  const changeLibraries = (libraries: LibraryMode[]) => {
    const documentIds = draft.documentIds.filter((id) => {
      const document = selectedDocuments.get(id);
      return (
        !document ||
        !draft.libraries.includes(document.library) ||
        libraries.includes(document.library)
      );
    });
    onChange({ ...draft, libraries, documentIds });
  };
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
        <ul
          aria-label={t("已指定文档")}
          className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto"
        >
          {Array.from(selectedIds, (id) => {
            const document = selectedDocuments.get(id);
            const available =
              document &&
              !document.deletedAt &&
              draft.libraries.includes(document.library);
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
      <Textarea
        rows={2}
        onPaste={fileInput.onPaste}
        value={draft.prompt}
        aria-label={t("输入消息")}
        placeholder={placeholder}
        onChange={(event) => onChange({ ...draft, prompt: event.target.value })}
        onCompositionEnd={(event) => {
          compositionEndedAt.current = event.timeStamp;
        }}
        onKeyDown={(event) => {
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
          }
        }}
        className="w-full"
      />
      <div className="compose-footer workbench-compose-footer">
        <div className="workbench-compose-tools flex min-w-0 items-center gap-1.5">
          <AddChatFiles add={fileInput.add} disabled={busy} />
          {onPermissionChange && (
            <WorkspacePermissionPicker
              value={workPermission ?? "read-only"}
              disabled={busy}
              onChange={onPermissionChange}
            />
          )}
          <WorkbenchScopePicker
            value={draft.libraries}
            onChange={changeLibraries}
            disabled={busy}
          />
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
              <PopoverTitle>
                {t("指定文档（最多 {{limit}} 份）", { limit: workbenchDocumentLimit })}
              </PopoverTitle>
              <Input
                ref={search}
                aria-label={t("搜索文档")}
                placeholder={t("搜索标题、作者或标签")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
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
                      disabled={
                        busy ||
                        (selectedIds.size >= workbenchDocumentLimit &&
                          !selectedIds.has(document.id))
                      }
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
                    : t("所选资料库中没有文档")}
                </p>
              )}
            </PopoverContent>
          </Popover>
        </div>
        <div className="workbench-compose-actions ml-auto flex min-w-0 items-center gap-1">
          <ModelSelector disabled={busy} onSettings={onSettings} />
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
