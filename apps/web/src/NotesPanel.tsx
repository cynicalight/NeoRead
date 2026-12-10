import { api } from "@neoread/api";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { AnnotationQuote } from "./AnnotationQuote";
import { useEffect, useRef, useState } from "react";
import { registerTabCloseGuard } from "./document-tab-guards";
import {
  Bookmark,
  Check,
  ChevronDown,
  CircleHelp,
  Download,
  Loader2,
  Pencil,
  Sparkles,
  StickyNote,
  Trash2,
} from "lucide-react";
import {
  locationLabel,
  type Annotation,
  type Document,
  type ImageAttachment,
  type Message,
  type TOCItem,
} from "@neoread/core";
import { bookmarkPlace } from "./navigation-model";
import { useDocumentNavigation } from "./navigation-state";
import { blockImageURL } from "@neoread/api";
import { imageLabel } from "./ImagePreview";
import { Button } from "@neoread/ui/components/button";
import { CopyButton } from "./CopyButton";
import { PaperNoteRichEditor } from "./PaperNoteRichEditor";
import { MessageMarkdown } from "./chat/MessageMarkdown";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@neoread/ui/components/collapsible";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import { toast } from "sonner";
import { copyText } from "./chat/clipboard";
import {
  colorLabel,
  documentOrder,
  highlightPalette,
  validHighlightColor,
} from "./annotations";
import { useReaderStore } from "./store";
import { SearchInput } from "./SearchInput";

export { documentOrder };

export type NotesFilter = "highlight" | "note" | "question" | "bookmark";
const filterLabels: Record<NotesFilter, string> = {
  highlight: "划线",
  note: "批注",
  question: "问题",
  bookmark: "书签",
};

export const matchesFilter = (a: Annotation, filter: NotesFilter) =>
  filter === "highlight"
    ? a.kind === "highlight" || a.kind === "underline"
    : a.kind === filter;

/** Colors used by more than one kind of mark are worth filtering by. */
export function annotationFacets(annotations: Annotation[]) {
  const colors = new Map<string, string>();
  for (const a of annotations) {
    if (a.kind !== "bookmark" && a.color)
      colors.set(a.color.toLowerCase(), a.color);
  }
  return {
    colors: colors.size > 1 ? [...colors.values()] : [],
  };
}

export const isOpenQuestion = (a: Annotation) =>
  a.kind === "question" && !a.answerId && !a.resolved;

const plain = (markdown: string) =>
  markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`~$]+/g, "")
    .replace(/^\s*(?:#+|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

function LinkedAnswerDialog({
  annotation,
  close,
}: {
  annotation: Annotation;
  close: () => void;
}) {
  const [answer, setAnswer] = useState<Message>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api
      .annotationAnswer(annotation.documentId, annotation.id, controller.signal)
      .then((message) => {
        if (!controller.signal.aborted) setAnswer(message);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [annotation.documentId, annotation.id]);

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>批注回答</DialogTitle>
        </DialogHeader>
        {answer ? (
          <div className="max-h-[65vh] overflow-y-auto">
            <MessageMarkdown content={answer.content} animated={false} />
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {error || "正在读取回答…"}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NoteCard({
  annotation: a,
  answer,
  figure,
  place,
  deleting,
  answering,
  onGo,
  onDelete,
  onSave,
  onAnswer,
  onResolve,
  onShowAnswer,
}: {
  annotation: Annotation;
  answer?: Message;
  /** A bookmark's page or chapter. */
  place?: string;
  /** The image block of a figure note in the current layout. */
  figure?: ImageAttachment;
  deleting: boolean;
  answering: boolean;
  onGo: () => void;
  onDelete: () => void;
  onSave: (note: string) => Promise<boolean>;
  onAnswer: () => void;
  onResolve: (resolved: boolean) => void;
  onShowAnswer: (id: string) => void;
}) {
  const [viewingAnswer, setViewingAnswer] = useState(false);
  // A figure card shows its image in place of the caption quote.
  const [failedImage, setFailedImage] = useState<string>();
  const image = figure && failedImage !== figure.id ? figure : undefined;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(a.note);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const closeState = useRef({ editing, saving, changed: false });
  closeState.current = {
    editing,
    saving,
    changed: draft !== a.note || uploading,
  };
  useEffect(
    () =>
      registerTabCloseGuard(a.documentId, () =>
        closeState.current.saving
          ? { blocked: true, message: "批注正在保存，请保存完成后再关闭。" }
          : closeState.current.editing && closeState.current.changed
            ? { message: "正在编辑的批注尚未保存，关闭后会丢失。" }
            : null,
      ),
    [a.documentId],
  );
  const question = a.kind === "question";
  return (
    <article className="note-card" data-kind={a.kind}>
      <div className="note-card-actions">
        {a.kind !== "bookmark" && !editing && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={question ? "编辑问题" : "编辑批注"}
            onClick={() => {
              setDraft(a.note);
              setEditing(true);
            }}
          >
            <Pencil />
          </Button>
        )}
        <CopyButton
          onCopy={() =>
            copyText(
              [a.quote || place || locationLabel(a.location), a.note]
                .map((part) => part.trim())
                .filter(Boolean)
                .join("\n\n"),
            )
          }
        />
        <Button
          size="icon-xs"
          variant="destructive-ghost"
          aria-label="删除记录"
          disabled={deleting}
          onClick={onDelete}
        >
          <Trash2 />
        </Button>
      </div>
      {image ? (
        <Button
          variant="ghost"
          className="note-figure"
          aria-label={`跳到${imageLabel(image)}`}
          onClick={onGo}
        >
          <img
            src={blockImageURL(a.documentId, image.id)}
            alt={image.caption || imageLabel(image)}
            loading="lazy"
            onError={() => setFailedImage(image.id)}
          />
        </Button>
      ) : (
        <Button
          variant="ghost"
          className="note-quote"
          style={
            (a.kind === "highlight" || a.kind === "underline") &&
            validHighlightColor(a.color)
              ? { borderLeftColor: a.color }
              : undefined
          }
          onClick={onGo}
        >
          {a.kind === "bookmark" && place ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <Bookmark className="size-3.5 shrink-0" aria-label="书签" />
              <span className="truncate">{place}</span>
            </span>
          ) : (
            <AnnotationQuote
              quote={a.quote || locationLabel(a.location)}
              location={a.location}
            />
          )}
        </Button>
      )}
      {a.location.type === "epub" && a.location.unresolved && (
        <p className="note-card-status">定位异常</p>
      )}
      {editing ? (
        <div
          className="note-editor"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !saving) setEditing(false);
          }}
        >
          <PaperNoteRichEditor
            documentId={a.documentId}
            body={draft}
            disabled={saving}
            ariaLabel={question ? "问题" : "批注"}
            placeholder={question ? "想弄清楚什么？" : "批注内容…"}
            autoFocus
            className="annotation-markdown-editor"
            diagnosticScope="annotation_note"
            onChange={setDraft}
            onUploadingChange={setUploading}
            toolbarPlacement="bottom"
            actions={
              <Button
                size="icon-sm"
                className="rounded-full"
                aria-label="保存"
                title="保存"
                disabled={saving || uploading || (question && !draft.trim())}
                onClick={() => {
                  setSaving(true);
                  void onSave(draft)
                    .then((ok) => ok && setEditing(false))
                    .finally(() => setSaving(false));
                }}
              >
                <Check className="size-3.5" />
              </Button>
            }
          />
        </div>
      ) : (
        a.note && (
          <MessageMarkdown
            content={a.note}
            animated={false}
            literalHtml
            noteImages
          />
        )
      )}
      {question && !editing && (
        <div className="note-question">
          {a.answerId ? (
            <Button
              variant="ghost"
              className="note-answer"
              onClick={() => {
                if (answer) onShowAnswer(answer.id);
                else setViewingAnswer(true);
              }}
            >
              <Sparkles className="size-3" />
              <span>
                {answer ? plain(answer.content).slice(0, 180) : "查看回答"}
              </span>
            </Button>
          ) : a.resolved ? (
            <Button size="xs" variant="ghost" onClick={() => onResolve(false)}>
              重新打开
            </Button>
          ) : (
            <>
              <Button
                size="xs"
                variant="secondary"
                disabled={answering}
                onClick={onAnswer}
              >
                {answering ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Sparkles />
                )}
                让 AI 回答
              </Button>
              <Button size="xs" variant="ghost" onClick={() => onResolve(true)}>
                标为已解决
              </Button>
            </>
          )}
        </div>
      )}
      {viewingAnswer && a.answerId && (
        <LinkedAnswerDialog
          key={a.answerId}
          annotation={a}
          close={() => setViewingAnswer(false)}
        />
      )}
    </article>
  );
}

export function NotesPanel({
  document: doc,
  annotations,
  messages,
  deleting,
  answering,
  onGo,
  onDelete,
  onSave,
  onAnswer,
  onResolve,
  onShowAnswer,
  onExport,
  figures,
  outline,
}: {
  document: Document;
  annotations: Annotation[];
  messages: Message[];
  deleting: ReadonlySet<string>;
  answering: ReadonlySet<string>;
  onGo: (annotation: Annotation) => void;
  onDelete: (id: string) => void;
  onSave: (
    annotation: Annotation,
    patch: { note: string; tags: string[] },
  ) => Promise<boolean>;
  onAnswer: (annotation: Annotation) => void;
  onResolve: (annotation: Annotation, resolved: boolean) => void;
  onShowAnswer: (id: string) => void;
  onExport: () => void;
  /** Images of figure notes by annotation ID. */
  figures: ReadonlyMap<string, ImageAttachment>;
  outline: TOCItem[];
}) {
  const navigation = useDocumentNavigation(doc.id);
  const [filter, setFilter] = useState<NotesFilter>("highlight");
  const [openOnly, setOpenOnly] = useState(false);
  const [color, setColor] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => setSearch(""), [doc.id]);
  const query = search.trim().toLocaleLowerCase();
  const facets = annotationFacets(annotations);
  const palette = highlightPalette(useReaderStore((s) => s.theme));
  // A color that no longer exists stops filtering.
  const activeColor = facets.colors.some(
    (c) => c.toLowerCase() === color.toLowerCase(),
  )
    ? color
    : "";
  const counts = Object.fromEntries(
    (Object.keys(filterLabels) as NotesFilter[]).map((key) => [
      key,
      annotations.filter((a) => matchesFilter(a, key)).length,
    ]),
  ) as Record<NotesFilter, number>;
  const open = annotations.filter(isOpenQuestion).length;
  const visible = annotations
    .filter(
      (a) =>
        matchesFilter(a, filter) &&
        (!openOnly || filter !== "question" || isOpenQuestion(a)) &&
        (!activeColor ||
          (a.kind !== "bookmark" &&
            a.color.toLowerCase() === activeColor.toLowerCase())) &&
        (!query || `${a.quote} ${a.note}`.toLocaleLowerCase().includes(query)),
    )
    .sort(documentOrder);
  const byId = new Map(messages.map((m) => [m.id, m]));
  return (
    <div className="notes-panel">
      <div className="notes-header">
        <Tabs
          value={filter}
          onValueChange={(value) => setFilter(value as NotesFilter)}
        >
          <TabsList aria-label="筛选记录" className="notes-filter">
            {(Object.keys(filterLabels) as NotesFilter[]).map((key) => (
              <TabsTrigger key={key} value={key} className="px-2 text-xs">
                {filterLabels[key]}
                {counts[key] > 0 && (
                  <small className="text-muted-foreground">{counts[key]}</small>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <SearchInput
          icon
          aria-label="搜索批注内容"
          placeholder="搜索批注内容"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => setSearch("")}
        />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="notes-list">
          {facets.colors.length > 0 && (
            <div className="notes-facets">
              <ToggleGroup
                aria-label="按颜色筛选"
                size="sm"
                spacing={0}
                value={activeColor ? [activeColor] : []}
                onValueChange={(value: string[]) => setColor(value[0] || "")}
              >
                {facets.colors.map((c) => (
                  <ToggleGroupItem
                    key={c}
                    value={c}
                    aria-label={`只看${colorLabel(c, palette)}`}
                    title={colorLabel(c, palette)}
                    className="size-7 min-w-7 px-0"
                  >
                    <span className="color-dot" style={{ background: c }} />
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}
          {filter === "question" && (open > 0 || openOnly) && (
            <Button
              size="xs"
              variant={openOnly ? "secondary" : "ghost"}
              aria-pressed={openOnly}
              className="mb-2"
              onClick={() => setOpenOnly(!openOnly)}
            >
              <CircleHelp />
              只看待回答（{open}）
            </Button>
          )}
          {!visible.length && (
            <div className="notes-empty">
              <StickyNote />
              <p>
                {query
                  ? "没有匹配的记录"
                  : filter === "question" && openOnly && open === 0
                    ? "暂无待回答的问题"
                    : annotations.length
                      ? "没有这类记录"
                      : "暂无批注"}
              </p>
              {!annotations.length && (
                <small>选中文字添加高亮、批注或问题。</small>
              )}
            </div>
          )}
          {visible.map((a) => (
            <NoteCard
              key={a.id}
              annotation={a}
              answer={a.answerId ? byId.get(a.answerId) : undefined}
              figure={figures.get(a.id)}
              place={
                a.kind === "bookmark"
                  ? bookmarkPlace(a.location, outline, navigation.state)
                  : undefined
              }
              deleting={deleting.has(a.id)}
              answering={answering.has(a.id)}
              onGo={() => onGo(a)}
              onDelete={() => onDelete(a.id)}
              onSave={(note) => onSave(a, { note, tags: a.tags || [] })}
              onAnswer={() => onAnswer(a)}
              onResolve={(resolved) => onResolve(a, resolved)}
              onShowAnswer={onShowAnswer}
            />
          ))}
        </div>
      </ScrollArea>
      <div className="notes-footer">
        <span>{annotations.length} 条记录</span>

        <Button size="sm" variant="ghost" onClick={onExport}>
          <Download />
          导出
        </Button>
      </div>
    </div>
  );
}
