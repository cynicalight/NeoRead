import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
import { BookGrid } from "./BookGrid";
import { BookMenuItems } from "./BookMenu";
import { ExportDocumentDialog } from "./ExportDocumentDialog";
import { DocumentBatchBar } from "./DocumentBatchBar";
import { CategoryDialog } from "./papers/CategoryDialog";
import { addTags } from "./papers/actions";
import { hasTag, paperCategories, paperTags, statusLabels } from "./papers/model";
import { useBookUI } from "./papers/state";
import { useClickIntent } from "./DetailSheet";
import { useReaderStore } from "./store";
import { displayTitleTranslation } from "./library";
import { DOCUMENT_DRAG_TYPE } from "./LibrarySidebar";
import { setPaperDragImage } from "./papers/paper-drag-image";
import { t } from "./i18n";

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
  batchContainer,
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
  /** Hosts the floating batch capsule, as in the paper library; without it the bar sits inline. */
  batchContainer?: HTMLElement | null;
}) {
  const showAuthors = useReaderStore(
    (state) => state.libraryPreferences.papers?.showAuthors !== false,
  );
  const showBilingualTitles = useReaderStore(
    (state) => state.libraryPreferences.showBilingualTitles === true,
  );
  const overviewJobs = useOverviewJobs();
  const selectionLabelId = useId();
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState(false);
  const [exportDocuments, setExportDocuments] = useState<Document[] | null>(
    null,
  );
  const [tagging, setTagging] = useState<string[] | null>(null);
  const allDocuments = useReaderStore((state) => state.documents);
  const bookPrefs = useReaderStore((state) => state.libraryPreferences.books);
  const view = useBookUI((state) => state.view);
  const category = view.startsWith("folder:") ? view.slice(7) : "";
  const books = allDocuments.filter((doc) => doc.library === "books");
  const categories = paperCategories(bookPrefs || {}, books);
  const tags = paperTags(books);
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
  const selectedDocs = documents.filter((d) => selected.has(d.id));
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
  const toggleButton = !onEditingChange && (
    <Button
      variant={selecting ? "secondary" : "ghost"}
      size="icon-sm"
      aria-label={selecting ? t("完成") : t("批量")}
      title={selecting ? t("完成") : t("批量")}
      aria-pressed={selecting}
      onClick={() => changeEditing(!selecting)}
    >
      {selecting ? <Check /> : <CheckSquare />}
    </Button>
  );
  const floating = !!onEditingChange && !!batchContainer;
  const floatBar = (bar: React.ReactNode) =>
    floating ? createPortal(bar, batchContainer) : bar;
  return (
    <section
      aria-label={t("文档列表")}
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
      {!onEditingChange && !selecting && (
        <div className="library-selection-bar">{toggleButton}</div>
      )}
      {selecting &&
        floatBar(
          <DocumentBatchBar
            className={floating ? "paper-batch-bar" : "library-selection-bar"}
            leading={toggleButton}
            docs={selectedDocs}
            allChecked={all}
            onToggleAll={() =>
              setSelection(
                all ? new Set() : new Set(documents.map((d) => d.id)),
              )
            }
            countLabel={t("已选 {{count}} 份", { count: selected.size })}
            categories={categories}
            tags={tags}
            category={category}
            onOpen={
              openDocuments &&
              ((docs) => {
                openDocuments(docs);
                changeEditing(false);
              })
            }
            onExport={setExportDocuments}
            onNewCategory={(docs) =>
              useBookUI.getState().setNaming(docs.map((d) => d.id))
            }
            onNewTag={(docs) => setTagging(docs.map((d) => d.id))}
            onTrash={removeSelected}
          />,
        )}
      <BookGrid
        documents={documents}
        view={libraryView}
        bilingual={showBilingualTitles}
      >
        {(doc, i, windowed, menuRef) => (
          <ContextMenu key={doc.id}>
            <ContextMenuTrigger
              render={<article />}
              className="book-card"
              data-book-id={windowed ? doc.id : undefined}
              aria-posinset={windowed ? i + 1 : undefined}
              aria-setsize={windowed ? documents.length : undefined}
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
                  t("本书"),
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
                <label className="book-select" data-document-action>
                  <span hidden id={`${selectionLabelId}-${doc.id}`}>
                    {t("选择 {{title}}", { title: doc.title })}
                  </span>
                  <Checkbox
                    checked={selected.has(doc.id)}
                    aria-labelledby={`${selectionLabelId}-${doc.id}`}
                    onCheckedChange={() => toggle(doc.id)}
                  />
                </label>
              )}
              <div className="book-cover-frame">
                <Button
                  variant="ghost"
                  title={doc.title}
                  aria-label={
                    onActivate
                      ? t("查看 {{title}} 的详情", { title: doc.title })
                      : t("打开 {{title}}", { title: doc.title })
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
                      {t("分析文档")}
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
                  aria-label={doc.favorite ? t("取消收藏") : t("收藏文档")}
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
                {statusLabels[doc.readingStatus]} · {Math.round(doc.percentage * 100)}%
                <span>{(doc.size / 1024 / 1024).toFixed(1)} MB</span>
              </p>
            </ContextMenuTrigger>
            <ContextMenuContent ref={menuRef}>
              <BookMenuItems
                kind="context"
                doc={doc}
                actions={{
                  overview: onOverview,
                  usage: onUsage,
                  move: onMove,
                  export: (doc) => setExportDocuments([doc]),
                  trash: (d) => void trash([d.id]),
                }}
              />
              {selecting && selected.has(doc.id) && selected.size > 1 && (
                <ContextMenuItem variant="destructive" onClick={removeSelected}>
                  <Trash2 />
                  {t("将所选 {{count}} 份移到回收站", { count: selected.size })}
                </ContextMenuItem>
              )}
            </ContextMenuContent>
          </ContextMenu>
        )}
      </BookGrid>
      {exportDocuments && (
        <ExportDocumentDialog
          key={exportDocuments.map((doc) => doc.id).join()}
          documents={exportDocuments}
          onClose={() => setExportDocuments(null)}
        />
      )}
      {tagging && (
        <CategoryDialog
          kind="tag"
          itemLabel={t("本图书")}
          count={tagging.length}
          suggestions={tags.filter((tag) =>
            documents.some(
              (doc) => tagging.includes(doc.id) && !hasTag(doc, tag),
            ),
          )}
          onClose={() => setTagging(null)}
          onSave={async (names) => {
            await addTags(
              documents.filter((d) => tagging.includes(d.id)),
              names,
            );
            return true;
          }}
        />
      )}
    </section>
  );
}
