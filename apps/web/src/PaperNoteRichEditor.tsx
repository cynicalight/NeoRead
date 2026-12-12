import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import { Textarea } from "@neoread/ui/components/textarea";
import { reportDiagnostic } from "./diagnostics";
import { diagnosticError } from "../../../packages/neoread-core/src/diagnostics";
import "./chat/markdown.css";
import { toast } from "sonner";
import { PaperNoteMathEditor } from "./PaperNoteMathEditor";
import type { MathEditRequest } from "./paper-note-math";
import { openNoteImagePreview } from "./NoteImage";
import { ObsidianNotePreview } from "./ObsidianNotePreview";
import { hasObsidianSyntax } from "./obsidian-note";
import {
  appendNoteMarkdown,
  mapTextOffset,
  pastedNoteImages,
  uploadNoteImages,
  type NoteInsertionPoint,
} from "./note-images";

type NoteEditorMode = "preview" | "rich" | "source";
const OBSIDIAN_LOSSLESS_MESSAGE =
  "笔记包含 Obsidian 扩展语法，已切换至源码编辑以保证无损保存";

export function PaperNoteRichEditor({
  documentId,
  body,
  disabled,
  onChange,
  onUploadingChange,
  onOrphanedImage,
  onBlur,
  header,
  leading,
  actions,
  besideTabs,
  toolbarPlacement = "top",
  ariaLabel = "编辑论文笔记",
  placeholder = "使用 Markdown 记录要点、疑问和启发…",
  autoFocus = false,
  className = "",
  diagnosticScope = "paper_note",
  enablePreview = false,
  defaultPreview = false,
  assetVersion = 0,
}: {
  /** Pasted images are uploaded only when a paper attachment ID is supplied. */
  documentId?: string;
  body: string;
  disabled: boolean;
  onChange: (body: string) => void;
  /** True while a pasted image is still uploading and not yet in `body`. */
  onUploadingChange?: (uploading: boolean) => void;
  /**
   * Receives image Markdown whose upload finished after this editor unmounted.
   * Omit when unmounting means discarding the draft.
   */
  onOrphanedImage?: (markdown: string) => void;
  onBlur?: () => void;
  /** Optional banner rendered above the note surface (e.g. Obsidian sync bar). */
  header?: ReactNode;
  /** Start-side toolbar slot; when set the mode tabs sit centered. */
  leading?: ReactNode;
  actions?: ReactNode;
  /** Controls placed right after the mode tabs, before the end-side actions. */
  besideTabs?: ReactNode;
  /** Compact editors keep their controls below the input. */
  toolbarPlacement?: "top" | "bottom";
  ariaLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  diagnosticScope?: "paper_note" | "annotation_note" | "workbench_report";
  /** Enables the Obsidian-compatible read/preview tab alongside rich and source modes. */
  enablePreview?: boolean;
  /** Opens in preview mode by default before the user explicitly picks a tab. */
  defaultPreview?: boolean;
  /** Incremented on manual refresh to reload updated relative note assets. */
  assetVersion?: number;
}) {
  const [mode, setMode] = useState<NoteEditorMode>("rich");
  const userSelectedMode = useRef(false);
  const obsidianBody = useMemo(
    () => (enablePreview ? hasObsidianSyntax(body) : false),
    [enablePreview, body],
  );
  const effectiveMode: NoteEditorMode = !enablePreview
    ? mode === "source"
      ? "source"
      : "rich"
    : userSelectedMode.current
      ? mode
      : !disabled && (defaultPreview || obsidianBody)
        ? "preview"
        : mode;
  const source = effectiveMode === "source";
  const preview = enablePreview && !disabled && effectiveMode === "preview";
  const [mathEdit, setMathEdit] = useState<
    (MathEditRequest & { id: number }) | null
  >(null);
  const mathEditSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [reason, setReason] = useState("");
  const [uploads, setUploads] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const sourceInput = useRef<HTMLTextAreaElement>(null);
  const focusRequested = useRef(false);
  const editorRef = useRef<{
    setMarkdown: (body: string) => void;
    focus?: () => void;
  } | null>(null);
  const showError = (
    error: unknown,
    stage: "import" | "initialize" | "synchronize",
  ) => {
    const unsupported =
      error instanceof Error &&
      error.message === "笔记包含暂不支持的格式，已保留在源码中编辑";
    try {
      reportDiagnostic({
        level: unsupported ? "warn" : "error",
        event: `${diagnosticScope}.editor.${stage}_fallback`,
        // Parser errors can contain Markdown in their message and stack.
        // Log only the controlled cause/type, never the exception text.
        detail: unsupported
          ? "unsupported_format"
          : diagnosticError(error).detail,
      });
    } catch {
      // A diagnostic transport failure must not prevent source-mode recovery.
    }
    setReason(
      error instanceof Error && error.message.includes("源码")
        ? error.message
        : "编辑器加载失败，已保留在源码中编辑",
    );
    setLoading(false);
    userSelectedMode.current = true;
    setMode("source");
  };
  const latest = useRef({
    body,
    onChange,
    onUploadingChange,
    onOrphanedImage,
  });
  latest.current = {
    body,
    onChange,
    onUploadingChange,
    onOrphanedImage,
  };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Source-mode paste positions are Markdown offsets; they follow every body
  // change, whichever editor or caller made it.
  const tracked = useRef(body);
  const textPoints = useRef(new Set<{ offset: number }>());
  const caret = useRef<{ start: number; end: number } | null>(null);
  const track = (next: string) => {
    const previous = tracked.current;
    if (next === previous) return;
    for (const point of textPoints.current)
      point.offset = mapTextOffset(previous, next, point.offset);
    tracked.current = next;
  };
  const commit = (next: string) => {
    const input = sourceInput.current;
    // A programmatic value change would otherwise throw the caret to the end.
    if (input && document.activeElement === input)
      caret.current = {
        start: mapTextOffset(tracked.current, next, input.selectionStart, 1),
        end: mapTextOffset(tracked.current, next, input.selectionEnd, 1),
      };
    track(next);
    latest.current.body = next;
    latest.current.onChange(next);
  };
  const pasteImages = (
    attachmentId: string,
    files: File[],
    point: NoteInsertionPoint,
  ) => {
    setUploads((count) => count + 1);
    void uploadNoteImages(attachmentId, files, new Date())
      .then(
        (markdown) => {
          if (!alive.current) {
            point.release();
            latest.current.onOrphanedImage?.(markdown);
            return;
          }
          if (point.insert(markdown)) return;
          // The rich editor that owned the position is gone (mode switch).
          commit(appendNoteMarkdown(tracked.current, markdown));
        },
        (error: unknown) => {
          point.release();
          toast.error("图片上传失败", {
            description: error instanceof Error ? error.message : undefined,
          });
        },
      )
      .finally(() => {
        if (alive.current) setUploads((count) => count - 1);
      });
  };
  const pasteRef = useRef(pasteImages);
  pasteRef.current = pasteImages;
  const uploading = uploads > 0;
  useEffect(() => {
    if (!uploading) return;
    latest.current.onUploadingChange?.(true);
    return () => latest.current.onUploadingChange?.(false);
  }, [uploading]);
  useLayoutEffect(() => {
    track(body);
    if (effectiveMode === "rich") {
      if (enablePreview && obsidianBody) {
        setReason(OBSIDIAN_LOSSLESS_MESSAGE);
        userSelectedMode.current = true;
        setMode("source");
      } else {
        try {
          editorRef.current?.setMarkdown(body);
        } catch (error) {
          showError(error, "synchronize");
        }
      }
    }
    const input = sourceInput.current;
    if (caret.current && input) {
      input.setSelectionRange(caret.current.start, caret.current.end);
      caret.current = null;
    }
  }, [body, effectiveMode, enablePreview, obsidianBody]);
  useEffect(() => {
    if (effectiveMode !== "rich" || disabled) return;
    if (enablePreview && obsidianBody) {
      setReason(OBSIDIAN_LOSSLESS_MESSAGE);
      setLoading(false);
      userSelectedMode.current = true;
      setMode("source");
      return;
    }
    let active = true;
    // A separate mount isolates pending async creation during Strict Mode cleanup.
    const mount = document.createElement("div");
    container.current!.append(mount);
    let destroy: (() => Promise<unknown>) | undefined;
    setLoading(true);
    setReason("");
    let stage: "import" | "initialize" | "synchronize" = "import";
    void import("./paper-note-milkdown")
      .then(({ createPaperNoteEditor }) => {
        stage = "initialize";
        return active
          ? createPaperNoteEditor(
              mount,
              () => latest.current.body,
              (markdown) => {
                if (!active) return;
                userSelectedMode.current = true;
                track(markdown);
                latest.current.body = markdown;
                latest.current.onChange(markdown);
              },
              {
                ariaLabel,
                onEditMath: (request) => {
                  if (active)
                    setMathEdit({ ...request, id: ++mathEditSequence.current });
                },
                onOpenImage: (request) => {
                  if (active) openNoteImagePreview(request);
                },
                onPasteImages: documentId
                  ? (files, point) => pasteRef.current(documentId, files, point)
                  : undefined,
              },
            )
          : undefined;
      })
      .then(async (editor) => {
        if (!editor) return;
        if (!active) {
          await editor.destroy();
          return;
        }
        destroy = () => editor.destroy();
        editorRef.current = editor;
        stage = "synchronize";
        editor.setMarkdown(latest.current.body);
        if (autoFocus) focusRequested.current = true;
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
        showError(error, stage);
      });
    return () => {
      active = false;
      editorRef.current = null;
      mount.remove();
      void destroy?.();
    };
  }, [
    effectiveMode,
    disabled,
    ariaLabel,
    autoFocus,
    documentId,
    enablePreview,
    obsidianBody,
  ]);
  // The rich surface shows (and animates in) while its chunk loads; there is
  // no loading notice or source fallback for the short wait.
  const showPreview = preview;
  const showSource = !showPreview && (source || disabled || !!reason);
  const showRich = !showPreview && !showSource;
  useLayoutEffect(() => {
    if (!showRich || loading || !focusRequested.current) return;
    focusRequested.current = false;
    editorRef.current?.focus?.();
  }, [showRich, loading]);
  const toolbar = (
    <div
      className="paper-note-toolbar"
      data-centered={leading ? "" : undefined}
    >
      {leading && <div className="paper-note-leading">{leading}</div>}
      <Tabs
        value={effectiveMode}
        onValueChange={(value) => {
          userSelectedMode.current = true;
          if (value === "preview") {
            setMathEdit(null);
            setReason("");
            setMode("preview");
          } else if (value === "source") {
            setMathEdit(null);
            setMode("source");
          } else if (enablePreview && obsidianBody) {
            setMathEdit(null);
            setReason(OBSIDIAN_LOSSLESS_MESSAGE);
            setMode("source");
          } else {
            setReason("");
            focusRequested.current = autoFocus;
            setMode("rich");
          }
        }}
      >
        <TabsList aria-label={`${ariaLabel}模式`}>
          {enablePreview && (
            <TabsTrigger value="preview" className="px-2.5 text-xs">
              预览
            </TabsTrigger>
          )}
          <TabsTrigger value="rich" className="px-2.5 text-xs">
            编辑
          </TabsTrigger>
          <TabsTrigger value="source" className="px-2.5 text-xs">
            源码
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {besideTabs}
      {actions && <div className="paper-note-actions">{actions}</div>}
    </div>
  );
  return (
    <div className={`paper-note-workspace ${className}`}>
      {toolbarPlacement === "top" && toolbar}
      {header}
      {!showPreview && reason && (
        <p className="paper-note-editor-message" role="status">
          {reason}
        </p>
      )}
      {uploading && (
        <p className="paper-note-editor-message" role="status">
          正在上传图片…
        </p>
      )}
      {showPreview && (
        <div className="paper-note-preview">
          <ObsidianNotePreview
            documentId={documentId}
            body={body}
            assetVersion={assetVersion}
          />
        </div>
      )}
      {showSource && (
        <Textarea
          ref={sourceInput}
          aria-label={ariaLabel}
          placeholder={placeholder}
          autoFocus={autoFocus && !disabled}
          disabled={disabled}
          value={body}
          onChange={(event) => {
            // Stay in source if the user starts typing while the chunk loads.
            userSelectedMode.current = true;
            setMode("source");
            track(event.target.value);
            latest.current.body = event.target.value;
            onChange(event.target.value);
          }}
          onPaste={(event) => {
            if (!documentId) return;
            const files = pastedNoteImages(event.clipboardData);
            if (!files.length) return;
            event.preventDefault();
            userSelectedMode.current = true;
            setMode("source");
            const input = event.currentTarget;
            const { selectionStart: start, selectionEnd: end, value } = input;
            const point = { offset: start };
            textPoints.current.add(point);
            const selected = value.slice(start, end);
            pasteImages(documentId, files, {
              insert(markdown) {
                if (!textPoints.current.delete(point)) return false;
                const current = tracked.current;
                const at = Math.min(point.offset, current.length);
                const end = current.startsWith(selected, at)
                  ? at + selected.length
                  : at;
                commit(current.slice(0, at) + markdown + current.slice(end));
                return true;
              },
              release: () => textPoints.current.delete(point),
            });
          }}
          onBlur={onBlur}
          className="paper-note-editor-input"
        />
      )}
      {showRich && mathEdit && (
        <PaperNoteMathEditor
          key={mathEdit.id}
          request={mathEdit}
          onClose={() => setMathEdit(null)}
        />
      )}
      <div
        ref={container}
        className="paper-note-rich message-markdown paper-note-markdown"
        hidden={!showRich}
        onBlur={onBlur}
      />
      {toolbarPlacement === "bottom" && toolbar}
    </div>
  );
}
