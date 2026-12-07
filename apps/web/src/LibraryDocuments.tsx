import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  FileText,
  ArrowUpRight,
  Star,
  CheckSquare,
  Trash2,
  Check,
} from "lucide-react";
import type { Document, LibraryMode, Processing } from "@neoread/core";
import { api } from "@neoread/api";
import { toast } from "sonner";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
} from "@neoread/ui/components/context-menu";
import { CoverOverview, useOverviewJobs } from "./DocumentOverview";
import { CoverProcessing } from "./ProcessingStatus";
import { toggleDocumentSelection, trashWithUndo } from "./library-actions";
import { BookCoverImage } from "./book-cover";
import { BookMenuItems } from "./BookMenu";
import { ExportDocumentDialog } from "./ExportDocumentDialog";
import { useClickIntent } from "./DetailSheet";
import { useReaderStore } from "./store";
import { displayTitleTranslation } from "./library";
import { DOCUMENT_DRAG_TYPE } from "./LibrarySidebar";
import { setPaperDragImage } from "./papers/paper-drag-image";

function BookTitleTranslation({ doc }: { doc: Document }) {
  const translated = displayTitleTranslation(doc);
  return translated ? (
    <span className="library-title-translation" title={translated}>
      {translated}
    </span>
  ) : null;
}

export function LibraryDocuments({
  documents,
  libraryView,
  jobs,
  processingError,
  openDocument,
  openDocuments,
  favorite,
  onMove,
  onSettings,
  onOverview,
  onUsage,
  editing,
  onEditingChange,
  activeId,
  onActivate,
}: {
  documents: Document[];
  libraryView: "grid" | "list";
  jobs: Processing[];
  processingError: string;
  openDocument: (doc: Document) => void;
  openDocuments?: (docs: Document[]) => void;
  favorite: (doc: Document) => void;
  onMove?: (doc: Document, library: LibraryMode) => void;
  onSettings: () => void;
  onOverview: (doc: Document) => void;
  onUsage: (doc: Document) => void;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  /** The document shown in the detail panel. */
  activeId?: string | null;
  /** Single click shows details and double click opens; without it, click opens. */
  onActivate?: (id: string | null) => void;
}) {
  const showAuthors = useReaderStore(
    (state) => state.libraryPreferences.papers?.showAuthors !== false,
  );
  const showBilingualTitles = useReaderStore(
    (state) => state.libraryPreferences.showBilingualTitles === true,
  );
  const overviewJobs = useOverviewJobs();
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState(false);
  const [exportDocument, setExportDocument] = useState<Document | null>(null);
  const clickIntent = useClickIntent(activeId);
  const pending = useRef(false);
  const dragImage = useRef<() => void>(undefined);
  const anchor = useRef<string | null>(null);
  const selected = new Set(
    documents.filter((d) => selection.has(d.id)).map((d) => d.id),
  );
  const selecting = editing ?? mode;
  const changeEditing = onEditingChange ?? setMode;
  useEffect(() => {
    if (!selecting) {
      setSelection(new Set());
      anchor.current = null;
    }
  }, [selecting]);
  const all = documents.length > 0 && selected.size === documents.length;
  const toggle = (id: string, range = false) => {
    setSelection(
      toggleDocumentSelection(
        selected,
        documents.map((d) => d.id),
        id,
        range ? anchor.current : null,
      ),
    );
    anchor.current = id;
  };
  const trash = async (ids: string[]) => {
    if (pending.current) return;
    pending.current = true;
    try {
      const result = await trashWithUndo(ids);
      setSelection(
        (current) =>
          new Set([...current].filter((id) => !result.deleted.includes(id))),
      );
      return result;
    } finally {
      pending.current = false;
    }
  };
  const removeSelected = () =>
    void trash([...selected]).then((result) => {
      if (result && !result.failed.length) changeEditing(false);
    });
  return (
    <section
      aria-label="文档列表"
      onKeyDown={(e) => {
        if (
          (e.target as Element).closest(
            'input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"]',
          )
        )
          return;
        if (
          selecting &&
          (e.metaKey || e.ctrlKey) &&
          e.key.toLowerCase() === "a"
        ) {
          e.preventDefault();
          setSelection(new Set(documents.map((d) => d.id)));
        }
        if (e.key === "Escape") {
          changeEditing(false);
          setSelection(new Set());
          onActivate?.(null);
        }
      }}
    >
      {(!onEditingChange || selecting) && (
        <div className="library-selection-bar">
          {!onEditingChange && (
            <Button
              variant={selecting ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={selecting ? "完成" : "批量"}
              title={selecting ? "完成" : "批量"}
              aria-pressed={selecting}
              onClick={() => changeEditing(!selecting)}
            >
              {selecting ? <Check /> : <CheckSquare />}
            </Button>
          )}
          {selecting && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={all}
                  indeterminate={selected.size > 0 && !all}
                  onCheckedChange={() =>
                    setSelection(
                      all ? new Set() : new Set(documents.map((d) => d.id)),
                    )
                  }
                />
                全选当前结果
              </label>
              <span className="text-sm text-muted-foreground" role="status">
                已选 {selected.size} 份
              </span>
              {openDocuments && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!selected.size}
                  onClick={() =>
                    openDocuments(
                      documents.filter((doc) => selected.has(doc.id)),
                    )
                  }
                >
                  <BookOpen />
                  在标签页中打开
                </Button>
              )}
              <Button
                size="sm"
                variant="destructive"
                className="ml-auto"
                disabled={!selected.size}
                onClick={removeSelected}
              >
                <Trash2 />
                移到回收站
              </Button>
            </>
          )}
        </div>
      )}
      <div
        className={`book-grid ${libraryView === "list" ? "book-list" : ""}`}
        data-bilingual-titles={showBilingualTitles || undefined}
      >
        {documents.map((doc, i) => (
          <ContextMenu key={doc.id}>
            <ContextMenuTrigger
              render={<article />}
              className="book-card"
              data-selected={selecting && selected.has(doc.id)}
              data-active={
                !selecting &&
                (activeId === doc.id || clickIntent.pending === doc.id)
              }
              tabIndex={0}
              aria-label={doc.title}
              draggable
              onDragStart={(e) => {
                const ids =
                  selecting && selected.has(doc.id) ? [...selected] : [doc.id];
                e.dataTransfer.setData(DOCUMENT_DRAG_TYPE, JSON.stringify(ids));
                e.dataTransfer.effectAllowed = "copy";
                dragImage.current?.();
                dragImage.current = setPaperDragImage(
                  e.dataTransfer,
                  doc.title,
                  ids.length,
                  "本书",
                );
              }}
              onDragEnd={() => {
                dragImage.current?.();
                dragImage.current = undefined;
              }}
              onKeyDown={(e) => {
                if (
                  e.target === e.currentTarget &&
                  (e.key === "Enter" || e.key === " ")
                ) {
                  e.preventDefault();
                  if (selecting) toggle(doc.id, e.shiftKey);
                  else if (e.key === " " && onActivate)
                    onActivate(activeId === doc.id ? null : doc.id);
                  else openDocument(doc);
                }
              }}
              onClick={(e) => {
                if (
                  selecting ||
                  !onActivate ||
                  // The second click of a double click opens instead.
                  e.detail > 1 ||
                  (e.target as Element).closest("[data-document-action]")
                )
                  return;
                // An open sheet switches books at once; otherwise the click
                // waits out the double-click window before showing it.
                if (activeId && activeId !== doc.id) onActivate(doc.id);
                else
                  clickIntent.defer(doc.id, () =>
                    onActivate(activeId === doc.id ? null : doc.id),
                  );
              }}
              onDoubleClick={(e) => {
                if (
                  !selecting &&
                  onActivate &&
                  !(e.target as Element).closest("[data-document-action]")
                ) {
                  clickIntent.cancel();
                  openDocument(doc);
                }
              }}
              onClickCapture={(e) => {
                if (
                  selecting &&
                  !(e.target as Element).closest(
                    '[data-document-action], [data-slot="checkbox"]',
                  )
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  toggle(doc.id, e.shiftKey);
                }
              }}
            >
              {selecting && (
                <div className="book-select" data-document-action>
                  <Checkbox
                    checked={selected.has(doc.id)}
                    aria-label={`选择 ${doc.title}`}
                    onCheckedChange={() => toggle(doc.id)}
                  />
                </div>
              )}
              <div className="book-cover-frame">
                <Button
                  variant="ghost"
                  title={doc.title}
                  aria-label={
                    onActivate
                      ? `查看 ${doc.title} 的详情`
                      : `打开 ${doc.title}`
                  }
                  className={`book-cover cover-${i % 4}`}
                  onClick={onActivate ? undefined : () => openDocument(doc)}
                >
                  <BookCoverImage doc={doc} />
                  <div className="cover-top">
                    <span>{doc.type.toUpperCase()}</span>
                    {doc.type === "epub" ? (
                      <BookOpen size={18} />
                    ) : (
                      <FileText size={18} />
                    )}
                  </div>
                  <div className="cover-text">
                    <div className="cover-title">{doc.title}</div>
                    {showAuthors && doc.author && (
                      <div className="cover-author" title={doc.author}>
                        {doc.author}
                      </div>
                    )}
                  </div>
                  <div className="cover-bottom">
                    <ArrowUpRight size={18} />
                  </div>
                  <div className="cover-decoration" />
                </Button>
                {overviewJobs.some(
                  (o) =>
                    o.documentId === doc.id &&
                    (!["complete", "canceled"].includes(o.status) ||
                      !jobs.some(
                        (j) =>
                          j.documentId === doc.id &&
                          (j.incomplete ||
                            j.status === "failed" ||
                            j.status === "waiting"),
                      )),
                ) &&
                !jobs.some(
                  (j) =>
                    j.documentId === doc.id &&
                    (j.status === "running" ||
                      j.status === "queued" ||
                      (!!j.bookLayout && j.bookLayout.status !== "complete")),
                ) ? (
                  <CoverOverview
                    job={overviewJobs.find((o) => o.documentId === doc.id)!}
                    onOpen={() => onOverview(doc)}
                  />
                ) : (
                  doc.type === "pdf" &&
                  (jobs.find((job) => job.documentId === doc.id) ? (
                    <CoverProcessing
                      job={jobs.find((job) => job.documentId === doc.id)!}
                      onSettings={onSettings}
                      unavailable={!!processingError}
                    />
                  ) : (
                    <Button
                      data-document-action
                      className="cover-analyze"
                      size="xs"
                      variant="secondary"
                      onClick={() =>
                        void api
                          .process(doc.id)
                          .catch((e) => toast.error(e.message))
                      }
                    >
                      分析文档
                    </Button>
                  ))
                )}
              </div>
              <div className="book-meta">
                <Button
                  title={doc.title}
                  className="book-title"
                  variant="ghost"
                  onClick={onActivate ? undefined : () => openDocument(doc)}
                >
                  <span>{doc.title}</span>
                  {showBilingualTitles && <BookTitleTranslation doc={doc} />}
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  data-document-action
                  aria-label={doc.favorite ? "取消收藏" : "收藏文档"}
                  onClick={() => void favorite(doc)}
                >
                  <Star
                    className={
                      doc.favorite ? "fill-current text-amber-500" : ""
                    }
                  />
                </Button>
              </div>
              <div className="book-progress">
                <div
                  style={{
                    width: `${Math.round(doc.percentage * 100)}%`,
                  }}
                />
              </div>
              <p className="book-status">
                {doc.percentage > 0
                  ? `已读 ${Math.round(doc.percentage * 100)}%`
                  : "还未开始阅读"}
                <span>{(doc.size / 1024 / 1024).toFixed(1)} MB</span>
              </p>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <BookMenuItems
                kind="context"
                doc={doc}
                actions={{
                  overview: onOverview,
                  usage: onUsage,
                  move: onMove,
                  export: setExportDocument,
                  trash: (d) => void trash([d.id]),
                }}
              />
              {selecting && selected.has(doc.id) && selected.size > 1 && (
                <ContextMenuItem variant="destructive" onClick={removeSelected}>
                  <Trash2 />
                  将所选 {selected.size} 份移到回收站
                </ContextMenuItem>
              )}
            </ContextMenuContent>
          </ContextMenu>
        ))}
      </div>
      {exportDocument && (
        <ExportDocumentDialog
          key={exportDocument.id}
          documents={[exportDocument]}
          onClose={() => setExportDocument(null)}
        />
      )}
    </section>
  );
}
