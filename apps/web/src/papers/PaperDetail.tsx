import {
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
} from "react";
import { toast } from "sonner";
import {
  BookOpen,
  Check,
  CircleCheck,
  ExternalLink,
  FolderPlus,
  Globe,
  Loader2,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Quote,
  RefreshCw,
  Star,
  X,
} from "lucide-react";
import type {
  Creator,
  Document,
  PaperItemType,
  PaperMetadataField,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { DetailSuggestion } from "../DetailSuggestion";
import { api, publicationURL } from "@neoread/api";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { Input } from "@neoread/ui/components/input";
import { Textarea } from "@neoread/ui/components/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { useReaderStore } from "../store";
import { BookCoverImage } from "../book-cover";
import { displayTitleTranslation, tagKey } from "../library";
import {
  lookupPaper,
  openLink,
  patchPapers,
  addToCategory,
  removeFromCategory,
  removeTag,
  savePaperPreferences,
  moveDocumentTag,
  setReadingStatus,
  setStarred,
} from "./actions";
import { copyText } from "../chat/clipboard";
import {
  creatorName,
  formatCreators,
  itemTypeLabels,
  paperCreators,
  paperLink,
  parseCreators,
  relativeTime,
  wasOpened,
} from "./format";
import {
  categoryLeaf,
  categoryTree,
  flattenCategories,
  paperCategories,
  togglePinned,
} from "./model";
import { usePaperUI } from "./state";
import { PaperMenuItems, type PaperMenuActions } from "./PaperMenu";
import { CitationMenuItems } from "./CitationMenu";
import { RelatedBack, RelatedDocuments } from "../RelatedDocuments";
import { useDetailScroll } from "../related-navigation";
import { PaperAttachments } from "./PaperAttachments";
import { PaperNotes } from "./PaperNotes";
import { conferenceVenue } from "./conferences";
import { ExpandToggle } from "../ExpandToggle";
import { t } from "../i18n";

const fieldLabels: Partial<Record<PaperMetadataField, string>> = {
  get date() {
    return t("日期");
  },
  get venue() {
    return t("出处");
  },
  get venueShort() {
    return t("出处简称");
  },
  get volume() {
    return t("卷");
  },
  get issue() {
    return t("期");
  },
  get pages() {
    return t("页码");
  },
  get publisher() {
    return t("出版者");
  },
  doi: "DOI",
  arxiv: "arXiv",
  get url() {
    return t("链接");
  },
  get affiliation() {
    return t("单位");
  },
  get shortTitle() {
    return t("短标题");
  },
  get translatedTitle() {
    return t("译名");
  },
  get remark() {
    return t("备注");
  },
  get abstract() {
    return t("摘要");
  },
};
const optionalFields: PaperMetadataField[] = [
  "volume",
  "issue",
  "pages",
  "publisher",
  "affiliation",
  "shortTitle",
];

const placeholders: Partial<Record<PaperMetadataField, string>> = {
  get date() {
    return t("2024 或 2024-05-17");
  },
  get doi() {
    return t("10.xxxx/… 或 doi.org 链接");
  },
  arxiv: "2401.01234",
  url: "https://",
  get remark() {
    return t("备注");
  },
  get translatedTitle() {
    return t("添加译名");
  },
};

function saveField(doc: Document, key: PaperMetadataField, value: unknown) {
  return patchPapers([[doc, { metadata: { [key]: value } }]]);
}

/** A text field that saves on blur or Enter and restores on Escape. */
export function Field({
  doc,
  name,
  multiline = false,
  label = fieldLabels[name],
  placeholder = placeholders[name],
}: {
  doc: Document;
  name: PaperMetadataField;
  multiline?: boolean;
  label?: string;
  placeholder?: string;
}) {
  const storedValue = String(doc.metadata[name] ?? "");
  const venue = name === "venueShort" ? conferenceVenue(doc.metadata) : null;
  const value = venue ? (venue.fullName ? venue.label : "") : storedValue;
  const commit = (next: string) => {
    if (next.trim() !== value) void saveField(doc, name, next.trim());
  };
  const props = {
    // Restore rejected edits even when the inferred display value stays unchanged.
    key: `${doc.id}:${storedValue}:${value}`,
    defaultValue: value,
    "aria-label": label,
    placeholder: placeholder || "—",
    className: "paper-field-input",
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      commit(e.currentTarget.value),
    onKeyDown: (
      e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      if (e.key === "Escape") {
        e.currentTarget.value = value;
        e.currentTarget.blur();
      }
      if (e.key === "Enter" && !multiline && !e.nativeEvent.isComposing) {
        e.preventDefault();
        e.currentTarget.blur();
      }
    },
  };
  return multiline ? <Textarea rows={1} {...props} /> : <Input {...props} />;
}

export function MarkReadButton({ doc }: { doc: Document }) {
  const [saving, setSaving] = useState(false);
  const done = doc.readingStatus === "done";
  const toggle = async () => {
    const status = !done ? "done" : doc.percentage > 0 ? "reading" : "unread";
    setSaving(true);
    try {
      if (await setReadingStatus([doc], status)) {
        toast.success(done ? t("已取消已读标记") : t("已标记为已读"), {
          id: "document-read-status",
        });
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="detail-mark-read absolute top-3 left-3 z-10 rounded-full"
      aria-label={t("标记为已读")}
      aria-pressed={done}
      title={done ? t("取消已读标记") : t("标记为已读")}
      disabled={saving}
      onClick={() => void toggle()}
    >
      <CircleCheck
        className={
          done ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
        }
      />
    </Button>
  );
}

export function PaperDetail({
  doc,
  actions,
}: {
  doc: Document;
  actions: PaperMenuActions;
}) {
  const all = useReaderStore((s) => s.documents);
  const prefs = useReaderStore((s) => s.libraryPreferences.papers) || {};
  const showBilingualTitles = useReaderStore(
    (s) => s.libraryPreferences.showBilingualTitles === true,
  );
  const translated = showBilingualTitles
    ? displayTitleTranslation(doc)
    : undefined;
  const papers = all.filter((d) => d.library === "papers");
  const categories = paperCategories(prefs, papers);
  const { ref, expanded, setExpanded } = useDetailScroll(doc.id);
  const [editingAbstract, setEditingAbstract] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [snapshotAvailable, setSnapshotAvailable] = useState(false);
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  useEffect(() => {
    let active = true;
    void api
      .snapshotStatus(doc.id)
      .then((result) => {
        if (active) setSnapshotAvailable(result.available);
      })
      .catch(() => {
        if (active) setSnapshotAvailable(false);
      });
    return () => {
      active = false;
    };
  }, [doc.id]);
  const m = doc.metadata;
  const link = paperLink(m);
  const percent = Math.round(doc.percentage * 100);
  const pinKey = `doc:${doc.id}`;
  const pinned = !!prefs.pinned?.includes(pinKey);
  const abstractLabel = editingAbstract
    ? t("完成")
    : m.abstract
      ? t("编辑摘要")
      : t("添加摘要");
  return (
    <aside
      ref={ref}
      className="paper-detail"
      aria-label={t("论文详情")}
    >
      <RelatedBack doc={doc} />
      <Dialog open={snapshotOpen} onOpenChange={setSnapshotOpen}>
        <DialogContent className="max-w-5xl h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{t("来源网页快照")}</DialogTitle>
          </DialogHeader>
          <iframe
            title={t("来源网页快照")}
            sandbox="allow-popups"
            className="min-h-0 flex-1 w-full rounded border"
            src={
              snapshotOpen ? publicationURL(doc.id, "snapshot.html") : undefined
            }
          />
        </DialogContent>
      </Dialog>
      <MarkReadButton key={doc.id} doc={doc} />
      <div className="paper-detail-body">
        <div className="book-detail-cover">
          <BookCoverImage doc={doc} />
        </div>
        <Textarea
          key={`${doc.id}:${doc.title}`}
          rows={1}
          aria-label={t("标题")}
          className="paper-title-input self-center text-center"
          defaultValue={doc.title}
          onBlur={(e) => {
            const title = e.currentTarget.value.trim();
            if (!title) e.currentTarget.value = doc.title;
            else if (title !== doc.title) void patchPapers([[doc, { title }]]);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
        {translated && <p className="detail-title-translation">{translated}</p>}
        {m.suggestedTitle && m.suggestedTitle !== doc.title && (
          <DetailSuggestion
            dismissLabel={t("删除 AI 建议标题")}
            dismiss={() =>
              void patchPapers([[doc, { metadata: { suggestedTitle: "" } }]])
            }
          >
            <Button
              variant="ghost"
              size="sm"
              className="paper-title-suggestion-apply"
              aria-label={t("应用 AI 建议标题：{{title}}", {
                title: m.suggestedTitle,
              })}
              title={m.suggestedTitle}
              disabled={lookingUp}
              onClick={() => {
                const title = m.suggestedTitle;
                if (!title) return;
                setLookingUp(true);
                void (async () => {
                  const saved = await patchPapers([
                    [doc, { title, metadata: { suggestedTitle: "" } }],
                  ]);
                  if (saved) await lookupPaper(doc);
                })().finally(() => setLookingUp(false));
              }}
            >
              <span>
                {t("AI 建议：{{title}}", { title: m.suggestedTitle })}
              </span>
            </Button>
          </DetailSuggestion>
        )}
        <Button className="paper-detail-open" onClick={() => actions.open(doc)}>
          <BookOpen />
          {percent > 1
            ? t("继续阅读 · {{percent}}%", { percent })
            : t("开始阅读")}
        </Button>
        <div className="paper-detail-actions">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="sm" variant="outline" />}
            >
              <Quote />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <CitationMenuItems kind="dropdown" docs={[doc]} />
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            size="sm"
            variant="outline"
            aria-label={doc.favorite ? t("取消星标") : t("加星标")}
            title={doc.favorite ? t("取消星标") : t("加星标")}
            aria-pressed={doc.favorite}
            onClick={() => void setStarred([doc], !doc.favorite)}
          >
            <Star
              className={doc.favorite ? "fill-current text-amber-500" : ""}
            />
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={pinned ? t("取消置顶") : t("置顶到侧栏")}
            title={pinned ? t("取消置顶") : t("置顶到侧栏")}
            aria-pressed={pinned}
            onClick={() =>
              void savePaperPreferences((p) => togglePinned(p, pinKey))
            }
          >
            <Pin className={pinned ? "fill-current" : ""} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={t("更多操作")}
                />
              }
            >
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <PaperMenuItems
                kind="dropdown"
                docs={[doc]}
                actions={actions}
                inPanel
                extra={
                  snapshotAvailable && (
                    <DropdownMenuItem onClick={() => setSnapshotOpen(true)}>
                      <Globe />
                      {t("查看网页快照")}
                    </DropdownMenuItem>
                  )
                }
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <dl className="paper-fields">
          <dt>{t("备注")}</dt>
          <dd>
            <Field doc={doc} name="remark" multiline />
          </dd>
          <dt>{t("分类")}</dt>
          <dd>
            <FolderChips
              doc={doc}
              categories={categories}
              onNew={() => actions.newCategory([doc])}
            />
          </dd>
          <dt>{t("标签")}</dt>
          <dd>
            <TagChips doc={doc} onAdd={() => actions.newTag([doc])} />
          </dd>
        </dl>
        <div className="paper-fields-heading">
          <h3>{t("论文信息")}</h3>
          {m.lookup === "pending" && (
            <span className="text-xs text-muted-foreground">
              {t("等待自动查找")}
            </span>
          )}
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            disabled={lookingUp}
            title={t("按 DOI、arXiv 编号或标题查找")}
            onClick={() => {
              setLookingUp(true);
              void lookupPaper(doc).finally(() => setLookingUp(false));
            }}
          >
            {lookingUp ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            {t("查找论文信息")}
          </Button>
        </div>
        <dl className="paper-fields">
          <FieldRow doc={doc} name="translatedTitle" />
          <dt>{t("类型")}</dt>
          <dd>
            <Select
              value={m.itemType || ""}
              onValueChange={(value) => {
                if (value) void saveField(doc, "itemType", value);
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={t("论文类型")}
                className="w-full"
              >
                <SelectValue>
                  {m.itemType ? itemTypeLabels[m.itemType] : t("未设置")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(itemTypeLabels) as PaperItemType[]).map((key) => (
                  <SelectItem key={key} value={key}>
                    {itemTypeLabels[key]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </dd>
          <dt>{t("作者")}</dt>
          <dd>
            <AuthorChips doc={doc} />
          </dd>
          <FieldRow doc={doc} name="date" />
          <FieldRow doc={doc} name="venue" />
          <FieldRow doc={doc} name="venueShort" />
          <FieldRow doc={doc} name="doi" />
          <FieldRow doc={doc} name="arxiv" />
          <dt>{t("链接")}</dt>
          <dd className="flex items-center gap-1">
            <Field doc={doc} name="url" />
            {link && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t("打开论文主页")}
                title={link}
                onClick={() => openLink(link)}
              >
                <ExternalLink />
              </Button>
            )}
          </dd>
          {optionalFields
            .filter((name) => String(m[name] ?? "").trim())
            .map((name) => (
              <FieldRow key={name} doc={doc} name={name} />
            ))}
          <dt>{t("添加于")}</dt>
          <dd className="paper-field-static">
            {relativeTime(doc.createdAt)}
            {wasOpened(doc) &&
              ` · ${t("上次打开 {{time}}", { time: relativeTime(doc.lastOpenedAt) })}`}
          </dd>
        </dl>
        <section className="paper-abstract">
          <div className="flex items-center justify-between">
            <h3>{t("摘要")}</h3>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={abstractLabel}
              title={abstractLabel}
              onClick={() => setEditingAbstract(!editingAbstract)}
            >
              {editingAbstract ? <Check /> : m.abstract ? <Pencil /> : <Plus />}
            </Button>
          </div>
          {editingAbstract ? (
            <Field doc={doc} name="abstract" multiline />
          ) : m.abstract ? (
            <>
              <p data-open={expanded}>{m.abstract}</p>
              <ExpandToggle open={expanded} onOpenChange={setExpanded} />
            </>
          ) : null}
        </section>
        <PaperAttachments key={doc.id} doc={doc} />
        <RelatedDocuments doc={doc} />
        <PaperNotes key={`notes:${doc.id}`} doc={doc} />
      </div>
    </aside>
  );
}

function FieldRow({ doc, name }: { doc: Document; name: PaperMetadataField }) {
  return (
    <>
      <dt>{fieldLabels[name]}</dt>
      <dd>
        <Field doc={doc} name={name} />
      </dd>
    </>
  );
}

/** One capsule per author: click copies, double click edits, × removes. */
function AuthorChips({ doc }: { doc: Document }) {
  const creators = paperCreators(doc);
  const [editing, setEditing] = useState<number | null>(null);
  const save = (next: Creator[]) => {
    if (JSON.stringify(next) !== JSON.stringify(doc.metadata.creators || []))
      void saveField(doc, "creators", next);
  };
  const commit = (index: number, text: string) => {
    setEditing(null);
    const parsed = parseCreators(text.replace(/\n/g, " "));
    const next = [...creators];
    next.splice(index, 1, ...parsed.slice(0, 1));
    if (index < creators.length || parsed.length) save(next);
  };
  const input = (index: number, value: string) => (
    <Input
      key={`edit-${index}`}
      autoFocus
      aria-label={index < creators.length ? t("编辑作者") : t("添加作者")}
      placeholder={t("姓, 名")}
      defaultValue={value}
      className="paper-chip-input"
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          commit(index, e.currentTarget.value);
        }
        if (e.key === "Escape") setEditing(null);
      }}
      onBlur={(e) => {
        if (editing === index) commit(index, e.currentTarget.value);
      }}
    />
  );
  return (
    <div className="paper-chips" aria-label={t("作者")}>
      {creators.map((c, index) =>
        editing === index ? (
          input(index, formatCreators([c]))
        ) : (
          <Chip
            key={index}
            label={creatorName(c)}
            title={t("单击复制，双击编辑")}
            removeLabel={t("删除作者 {{name}}", { name: creatorName(c) })}
            onClick={() => void copyText(creatorName(c), t("已复制作者"))}
            onDoubleClick={() => setEditing(index)}
            onRemove={() => save(creators.filter((_, i) => i !== index))}
          />
        ),
      )}
      {editing === creators.length ? (
        input(creators.length, "")
      ) : (
        <Button
          size="icon-xs"
          variant="ghost"
          className="rounded-full"
          aria-label={t("添加作者")}
          onClick={() => setEditing(creators.length)}
        >
          <Plus />
        </Button>
      )}
    </div>
  );
}

/** Makes a capsule draggable; `drop` marks the slot a drag would land in. */
interface ChipReorder {
  id: string;
  dragging: boolean;
  drop?: "before" | "after";
  handlers: Pick<
    HTMLAttributes<HTMLSpanElement>,
    "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop" | "onDragEnd"
  >;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/** A removable capsule. */
function Chip({
  label,
  title,
  removeLabel,
  onClick,
  onDoubleClick,
  onRemove,
  reorder,
}: {
  label: string;
  title?: string;
  removeLabel: string;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onRemove: () => void;
  reorder?: ChipReorder;
}) {
  return (
    <span
      className="paper-chip"
      data-chip={reorder?.id}
      data-dragging={reorder?.dragging || undefined}
      data-drop={reorder?.drop}
      draggable={reorder ? true : undefined}
      {...reorder?.handlers}
    >
      <Button
        size="xs"
        variant="ghost"
        title={title || label}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onKeyDown={reorder?.onKeyDown}
      >
        {label}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={removeLabel}
        onClick={onRemove}
      >
        <X />
      </Button>
    </span>
  );
}

/** The categories (folders) a paper is filed in; click one to open it. */
function FolderChips({
  doc,
  categories,
  onNew,
}: {
  doc: Document;
  categories: string[];
  onNew: () => void;
}) {
  const setView = usePaperUI((s) => s.setView);
  const inside = (name: string) =>
    doc.folders.some((f) => f.toLowerCase() === name.toLowerCase());
  return (
    <div className="paper-chips paper-folder-chips" aria-label={t("分类")}>
      {doc.folders.map((folder) => (
        <Chip
          key={folder}
          label={folder.replaceAll("/", " / ")}
          title={t("打开“{{name}}”", { name: categoryLeaf(folder) })}
          removeLabel={t("移出分类 {{name}}", { name: folder })}
          onClick={() => setView(`folder:${folder}`)}
          onRemove={() => void removeFromCategory([doc], folder)}
        />
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              className="rounded-full"
              aria-label={t("加入分类")}
            />
          }
        >
          <Plus />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-48">
          {flattenCategories(categoryTree(categories))
            .filter((node) => !inside(node.name))
            .map((node) => (
              <DropdownMenuItem
                key={node.name}
                onClick={() => void addToCategory([doc], node.name)}
              >
                <span
                  className="truncate"
                  style={{ paddingLeft: node.depth * 12 }}
                >
                  {node.label}
                </span>
              </DropdownMenuItem>
            ))}
          {categories.some((name) => !inside(name)) && (
            <DropdownMenuSeparator />
          )}
          <DropdownMenuItem onClick={onNew}>
            <FolderPlus />
            {t("新建分类…")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The paper's tags; click one to list every paper carrying it. */
export function TagChips({
  doc,
  onAdd,
  onSelect,
}: {
  doc: Document;
  onAdd: () => void;
  onSelect?: (tag: string) => void;
}) {
  const setView = usePaperUI((s) => s.setView);
  const row = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{
    id: string;
    side: "before" | "after";
  } | null>(null);
  const refocus = useRef<string | null>(null);
  // Moving a node can drop focus, so give it back once the new order renders.
  useEffect(() => {
    const id = refocus.current;
    refocus.current = null;
    if (!id) return;
    [...(row.current?.querySelectorAll<HTMLElement>("[data-chip]") ?? [])]
      .find((chip) => chip.dataset.chip === id)
      ?.querySelector("button")
      ?.focus();
  });
  const endDrag = () => {
    setDragging(null);
    setDrop(null);
  };
  const reorder = (tag: string, index: number): ChipReorder | undefined => {
    if (doc.tags.length < 2) return undefined;
    const id = tagKey(tag);
    return {
      id,
      dragging: dragging === id,
      drop: drop?.id === id ? drop.side : undefined,
      handlers: {
        onDragStart: (event) => {
          setDragging(id);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-neoread-tag", id);
        },
        onDragOver: (event) => {
          if (!dragging || dragging === id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const box = event.currentTarget.getBoundingClientRect();
          const side =
            event.clientX < box.left + box.width / 2 ? "before" : "after";
          setDrop((current) =>
            current?.id === id && current.side === side
              ? current
              : { id, side },
          );
        },
        onDragLeave: (event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            setDrop((current) => (current?.id === id ? null : current));
        },
        onDrop: (event) => {
          event.preventDefault();
          const moved = doc.tags.find((item) => tagKey(item) === dragging);
          if (moved && drop?.id === id)
            void moveDocumentTag(doc, moved, tag, drop.side);
          endDrag();
        },
        onDragEnd: endDrag,
      },
      onKeyDown: (event) => {
        const by =
          event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        if (!event.altKey || !by) return;
        event.preventDefault();
        event.stopPropagation();
        const neighbour = doc.tags[index + by];
        if (!neighbour) return;
        refocus.current = id;
        void moveDocumentTag(doc, tag, neighbour, by < 0 ? "before" : "after");
      },
    };
  };
  return (
    <div
      ref={row}
      className="paper-chips paper-tag-chips"
      aria-label={t("标签")}
    >
      {doc.tags.map((tag, index) => (
        <Chip
          key={tag}
          reorder={reorder(tag, index)}
          label={`#${tag}`}
          title={
            doc.library === "books"
              ? t("查看带 #{{tag}} 的图书", { tag })
              : t("查看带 #{{tag}} 的论文", { tag })
          }
          removeLabel={t("删除标签 {{tag}}", { tag })}
          onClick={() => (onSelect ? onSelect(tag) : setView(`tag:${tag}`))}
          onRemove={() => void removeTag([doc], tag)}
        />
      ))}
      <Button
        size="icon-xs"
        variant="ghost"
        className="rounded-full"
        aria-label={t("添加标签")}
        onClick={onAdd}
      >
        <Plus />
      </Button>
    </div>
  );
}
