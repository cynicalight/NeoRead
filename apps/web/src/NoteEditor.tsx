import { t } from "./i18n";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Textarea } from "@neoread/ui/components/textarea";
import { reportDiagnostic } from "./diagnostics";
import { diagnosticError } from "../../../packages/neoread-core/src/diagnostics";
import "./chat/markdown.css";
import { toast } from "sonner";
import { openNoteImagePreview } from "./NoteImage";
import {
  appendNoteMarkdown,
  mapTextOffset,
  pastedNoteImages,
  uploadNoteImages,
  type NoteInsertionPoint,
} from "./note-images";
import type {
  NoteEditorInstance,
  SlashState,
} from "./note-editor/note-editor";
import type { NoteAction } from "./note-editor/note-actions";
import type { NoteRect } from "./note-editor/note-actions";
import {
  NoteCiteCard,
  NoteCitePicker,
  NoteFloatingToolbar,
  NoteFormatToolbar,
  NoteSearchBar,
  NoteSlashMenu,
} from "./note-editor/NoteToolbar";
import {
  citationLink,
  type NoteCitationSource,
} from "./note-editor/note-citations";
import { registerPaperNoteInsert } from "./paper-note-insert";
import {
  slashCommands,
  type NoteToolbarContext,
} from "./note-editor/note-toolbar-model";
import { openNoteLink } from "./note-editor/note-links";

export type NoteEditorScope = "paper_note" | "annotation_note" | "workbench_report";

/**
 * The note editor every entry shares: Markdown live preview (CodeMirror 6)
 * with a format toolbar, a floating selection capsule and slash commands.
 * The Markdown text is the only source; loading never rewrites it.
 */
export function NoteEditor({
  documentId,
  newlineAfterImagePaste = false,
  body,
  disabled,
  onChange,
  onUploadingChange,
  onOrphanedImage,
  onBlur,
  leading,
  actions,
  besideTabs,
  compact = false,
  ariaLabel = t("编辑论文笔记"),
  placeholder = t("使用 Markdown 记录要点、疑问和启发…"),
  autoFocus = false,
  className = "",
  diagnosticScope = "paper_note",
  citations,
}: {
  /** Pasted images are uploaded only when a paper attachment ID is supplied. */
  documentId?: string;
  newlineAfterImagePaste?: boolean;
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
  /** Start of the control row under the editor. */
  leading?: ReactNode;
  actions?: ReactNode;
  /** Controls after `leading`, before the end-side actions. */
  besideTabs?: ReactNode;
  /** Cards keep only the floating capsule and slash commands. */
  compact?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  diagnosticScope?: NoteEditorScope;
  /**
   * Annotations this note can cite. The reader's 「引用到笔记」 inserts at
   * this editor's caret while it is open.
   */
  citations?: NoteCitationSource;
}) {
  const [failed, setFailed] = useState(false);
  const [editor, setEditor] = useState<NoteEditorInstance | null>(null);
  const [uploads, setUploads] = useState(0);
  const [revision, setRevision] = useState(0);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [searchHost, setSearchHost] = useState<HTMLElement | null>(null);
  const [picker, setPicker] = useState<NoteRect | null>(null);
  const [citeHover, setCiteHover] = useState<{
    href: string;
    label: string;
    rect: NoteRect;
  } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const container = useRef<HTMLDivElement>(null);
  const sourceInput = useRef<HTMLTextAreaElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const latest = useRef({
    body,
    onChange,
    onUploadingChange,
    onOrphanedImage,
  });
  useLayoutEffect(() => {
    latest.current = {
      body,
      onChange,
      onUploadingChange,
      onOrphanedImage,
    };
  });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Fallback-mode paste positions are Markdown offsets; they follow every
  // body change, whichever editor or caller made it.
  const tracked = useRef(body);
  const textPoints = useRef(new Set<{ offset: number }>());
  const track = (next: string) => {
    const previous = tracked.current;
    if (next === previous) return;
    for (const point of textPoints.current)
      point.offset = mapTextOffset(previous, next, point.offset);
    tracked.current = next;
  };
  const commit = (next: string) => {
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
          // The editor that owned the position is gone.
          commit(appendNoteMarkdown(tracked.current, markdown));
        },
        (error: unknown) => {
          point.release();
          toast.error(t("图片上传失败"), {
            description: error instanceof Error ? error.message : undefined,
          });
        },
      )
      .finally(() => {
        if (alive.current) setUploads((count) => count - 1);
      });
  };
  const pasteRef = useRef(pasteImages);
  useLayoutEffect(() => {
    pasteRef.current = pasteImages;
  });
  const uploading = uploads > 0;
  useEffect(() => {
    if (!uploading) return;
    latest.current.onUploadingChange?.(true);
    return () => latest.current.onUploadingChange?.(false);
  }, [uploading]);
  useLayoutEffect(() => {
    track(body);
    editor?.setMarkdown(body);
  }, [body, editor]);
  const slashRef = useRef({
    slash,
    slashIndex,
    run: (_index: number) => {},
  });
  const contextRef = useRef<NoteToolbarContext>({ canUpload: !!documentId });
  const citeRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (disabled || failed) return;
    let active = true;
    // A separate mount isolates pending async creation during Strict Mode cleanup.
    const mount = document.createElement("div");
    mount.className = "note-editor-mount";
    container.current?.append(mount);
    let created: NoteEditorInstance | undefined;
    let stage: "import" | "initialize" = "import";
    void import("./note-editor/note-editor")
      .then(({ createNoteEditor }) => {
        if (!active) return;
        stage = "initialize";
        created = createNoteEditor(
          mount,
          () => latest.current.body,
          (markdown) => {
            if (!active) return;
            track(markdown);
            latest.current.body = markdown;
            latest.current.onChange(markdown);
          },
          {
            ariaLabel,
            placeholder,
            onOpenImage: (request) => {
              if (active) openNoteImagePreview(request);
            },
            newlineAfterImagePaste,
            onPasteImages: documentId
              ? (files, point) => pasteRef.current(documentId, files, point)
              : undefined,
            onOpenLink: (url) => void openNoteLink(url),
            onUpdate: (update) => {
              if (
                update.selectionSet ||
                update.docChanged ||
                update.focusChanged ||
                update.geometryChanged
              )
                setRevision((value) => value + 1);
            },
            onSlash: (next) => {
              setSlash(next);
              setSlashIndex(0);
            },
            onSlashKey: (key) => {
              const { slash: open, slashIndex: index, run } = slashRef.current;
              if (!open) return false;
              const count = slashCommands(open.query, contextRef.current)
                .length;
              if (!count) return false;
              if (key === "up") setSlashIndex((index - 1 + count) % count);
              else if (key === "down") setSlashIndex((index + 1) % count);
              else if (key === "enter") run(index);
              return true;
            },
            onSearchPanel: (dom) => {
              if (active) setSearchHost(dom);
            },
            onCite: () => citeRef.current(),
          },
        );
        if (autoFocus) created.focus();
        setEditor(created);
      })
      .catch((error: unknown) => {
        if (!active) return;
        try {
          reportDiagnostic({
            level: "error",
            event: "note_editor.load_failed",
            // Errors can carry Markdown in their message and stack. Log
            // only the controlled scope, stage and error type.
            detail: `${diagnosticScope} ${stage} ${diagnosticError(error).detail}`,
          });
        } catch {
          // A diagnostic transport failure must not block the fallback.
        }
        setFailed(true);
      });
    return () => {
      active = false;
      setEditor(null);
      setSlash(null);
      setSearchHost(null);
      setPicker(null);
      setCiteHover(null);
      mount.remove();
      void created?.destroy();
    };
  }, [disabled, failed, ariaLabel, autoFocus, documentId, placeholder, diagnosticScope, newlineAfterImagePaste]);
  const canCite = !!citations;
  const toolbarContext = useMemo<NoteToolbarContext>(
    () => ({ canUpload: !!documentId, canCite }),
    [documentId, canCite],
  );
  useEffect(() => {
    if (!editor) return;
    editor.setHost({
      citation: (target) =>
        citations && target.annotation
          ? citations.lookup(target.annotation, target.id)
          : undefined,
    });
  }, [editor, citations]);
  const citedDocument = citations?.documentId;
  useEffect(() => {
    if (!editor || !citedDocument) return;
    return registerPaperNoteInsert(citedDocument, (markdown) => {
      editor.insertExternal(markdown);
      return true;
    });
  }, [editor, citedDocument]);
  const openPicker = (anchor?: NoteRect) => {
    if (!editor || !citations) return;
    const at =
      anchor ?? editor.caretRect(editor.view.state.selection.main.head);
    if (at) setPicker(at);
  };
  useLayoutEffect(() => {
    citeRef.current = () => openPicker();
  });
  const hoverCite = (target: EventTarget | null) => {
    clearTimeout(hoverTimer.current);
    const chip =
      target instanceof Element
        ? target.closest<HTMLElement>("[data-note-cite]")
        : null;
    const href = chip?.dataset.noteCite;
    if (!chip || !href) {
      hoverTimer.current = setTimeout(() => setCiteHover(null), 160);
      return;
    }
    if (citeHover?.href === href) return;
    const { left, top, right, bottom } = chip.getBoundingClientRect();
    setCiteHover({
      href,
      label: chip.textContent.trim(),
      rect: { left, top, right, bottom },
    });
  };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const hovered = citeHover ? citationLink(citeHover.href) : null;
  useLayoutEffect(() => {
    contextRef.current = toolbarContext;
  });
  const exec = (action: NoteAction) => editor?.exec(action);
  const chooseImage = () => imageInput.current?.click();
  const runSlash = (index: number) => {
    const command = slashCommands(slash?.query ?? "", toolbarContext)[index];
    if (!editor || !command) return;
    editor.takeSlash();
    if (command.id === "image") chooseImage();
    else if (command.id === "cite") openPicker();
    else if (command.action) exec(command.action);
  };
  useLayoutEffect(() => {
    slashRef.current = { slash, slashIndex, run: runSlash };
  });
  const showFallback = failed || disabled;
  // The editor's own state, read again on every editor update (`revision`).
  const block = revision >= 0 ? editor?.snapshot().block : undefined;
  useEffect(() => {
    if (failed && autoFocus) sourceInput.current?.focus();
  }, [failed, autoFocus]);
  const hasControls = Boolean(leading) || Boolean(besideTabs) || Boolean(actions);
  return (
    <div
      className={`paper-note-workspace ${className}`}
      data-compact={compact ? "" : undefined}
    >
      {!compact && (
        <NoteFormatToolbar
          editor={editor}
          block={block ?? "paragraph"}
          disabled={showFallback || !editor}
          context={toolbarContext}
          exec={exec}
          onImage={chooseImage}
          onCite={canCite ? openPicker : undefined}
        />
      )}
      {failed && (
        <p className="paper-note-editor-message" role="status">
          {t("编辑器加载失败，已切换为纯文本编辑")}
        </p>
      )}
      {uploading && (
        <p className="paper-note-editor-message" role="status">
          {t("正在上传图片…")}
        </p>
      )}
      {showFallback && (
        <Textarea
          ref={sourceInput}
          aria-label={ariaLabel}
          placeholder={placeholder}
          disabled={disabled}
          value={body}
          onChange={(event) => {
            track(event.target.value);
            latest.current.body = event.target.value;
            onChange(event.target.value);
          }}
          onPaste={(event) => {
            if (!documentId) return;
            const files = pastedNoteImages(event.clipboardData);
            if (!files.length) return;
            event.preventDefault();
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
                const stop = current.startsWith(selected, at)
                  ? at + selected.length
                  : at;
                const insert = newlineAfterImagePaste && current[stop] !== "\n"
                  ? `${markdown}\n`
                  : markdown;
                if (!input.isConnected || input.value !== current) {
                  commit(current.slice(0, at) + insert + current.slice(stop));
                  return true;
                }
                const follow =
                  newlineAfterImagePaste &&
                  document.activeElement === input &&
                  current === value &&
                  input.selectionStart === start &&
                  input.selectionEnd === end;
                input.setRangeText(insert, at, stop, "preserve");
                if (follow) {
                  const caret = at + markdown.length + 1;
                  input.setSelectionRange(caret, caret);
                }
                commit(input.value);
                return true;
              },
              release: () => textPoints.current.delete(point),
            });
          }}
          onBlur={onBlur}
          className="paper-note-editor-input"
        />
      )}
      <div
        ref={container}
        className="paper-note-rich message-markdown paper-note-markdown"
        hidden={showFallback}
        onMouseOver={(event) => hoverCite(event.target)}
        onFocus={(event) => hoverCite(event.target)}
        onMouseLeave={() => hoverCite(null)}
        onBlur={(event) => {
          // Focus moving into the editor's own popups is not a blur.
          const next = event.relatedTarget;
          if (
            next instanceof Element &&
            (container.current?.contains(next) ||
              next.closest("[data-note-editor-popup]"))
          )
            return;
          onBlur?.();
        }}
      />
      {hasControls ? (
        <div
          className="paper-note-toolbar"
          data-centered={leading ? "" : undefined}
        >
          {leading ? <div className="paper-note-leading">{leading}</div> : null}
          {besideTabs}
          {actions ? <div className="paper-note-actions">{actions}</div> : null}
        </div>
      ) : null}
      {editor && !showFallback && (
        <NoteFloatingToolbar
          editor={editor}
          revision={revision}
          exec={exec}
          suppressed={!!slash}
        />
      )}
      {editor && slash && (
        <NoteSlashMenu
          editor={editor}
          slash={slash}
          index={slashIndex}
          context={toolbarContext}
          onIndexChange={setSlashIndex}
          onRun={runSlash}
        />
      )}
      {editor && picker && citations && (
        <NoteCitePicker
          editor={editor}
          source={citations}
          anchor={picker}
          onClose={() => setPicker(null)}
        />
      )}
      {editor && citeHover && hovered && !picker && (
        <NoteCiteCard
          editor={editor}
          anchor={citeHover.rect}
          label={citeHover.label}
          info={
            hovered.annotation
              ? citations?.lookup(hovered.annotation, hovered.id)
              : undefined
          }
          onOpen={() => {
            setCiteHover(null);
            void openNoteLink(citeHover.href);
          }}
          onHover={(inside) => {
            clearTimeout(hoverTimer.current);
            if (!inside)
              hoverTimer.current = setTimeout(() => setCiteHover(null), 160);
          }}
        />
      )}
      {editor && searchHost && (
        <NoteSearchBar editor={editor} host={searchHost} />
      )}
      <input
        ref={imageInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (!files.length || !documentId || !editor) return;
          pasteImages(documentId, files, editor.insertionPoint());
        }}
      />
    </div>
  );
}
