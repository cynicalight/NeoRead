import { useEffect, useState } from "react";
import {
  BookOpen,
  ExternalLink,
  FolderPlus,
  Globe,
  Loader2,
  MoreHorizontal,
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
import { Badge } from "@neoread/ui/components/badge";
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
import { displayTitleTranslation } from "../library";
import {
  lookupPaper,
  openLink,
  patchPapers,
  addToCategory,
  removeFromCategory,
  removeTag,
  savePaperPreferences,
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
import { RelatedPapers } from "./RelatedPapers";
import { PaperAttachments } from "./PaperAttachments";
import { conferenceVenue } from "./conferences";

const fieldLabels: Partial<Record<PaperMetadataField, string>> = {
  date: "日期",
  venue: "出处",
  venueShort: "出处简称",
  volume: "卷",
  issue: "期",
  pages: "页码",
  publisher: "出版者",
  doi: "DOI",
  arxiv: "arXiv",
  url: "链接",
  affiliation: "单位",
  shortTitle: "短标题",
  translatedTitle: "译名",
  remark: "备注",
  abstract: "摘要",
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
  date: "2024 或 2024-05-17",
  doi: "10.xxxx/… 或 doi.org 链接",
  arxiv: "2401.01234",
  url: "https://",
  remark: "备注",
  translatedTitle: "添加译名",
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
  const value = venue
    ? venue.fullName
      ? venue.label
      : ""
    : storedValue;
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
  const [abstractOpen, setAbstractOpen] = useState(false);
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
  return (
    <aside className="paper-detail" aria-label="论文详情">
      <Dialog open={snapshotOpen} onOpenChange={setSnapshotOpen}>
        <DialogContent className="max-w-5xl h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>来源网页快照</DialogTitle>
          </DialogHeader>
          <iframe
            title="来源网页快照"
            sandbox="allow-popups"
            className="min-h-0 flex-1 w-full rounded border"
            src={
              snapshotOpen ? publicationURL(doc.id, "snapshot.html") : undefined
            }
          />
        </DialogContent>
      </Dialog>
      <div className="paper-detail-body">
        <div className="book-detail-cover">
          <BookCoverImage doc={doc} />
        </div>
        <Textarea
          key={`${doc.id}:${doc.title}`}
          rows={1}
          aria-label="标题"
          className="paper-title-input"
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
          <Badge
            variant="secondary"
            className="paper-title-suggestion !h-auto !overflow-visible !p-0 !whitespace-normal"
          >
            <Button
              variant="ghost"
              size="sm"
              className="paper-title-suggestion-apply"
              aria-label={`应用 AI 建议标题：${m.suggestedTitle}`}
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
              <span>AI 建议：{m.suggestedTitle}</span>
            </Button>
            <Button
              variant="destructive-ghost"
              size="icon"
              className="paper-title-suggestion-dismiss"
              aria-label="删除 AI 建议标题"
              onClick={() =>
                void patchPapers([[doc, { metadata: { suggestedTitle: "" } }]])
              }
            >
              <X />
            </Button>
          </Badge>
        )}
        <Button className="paper-detail-open" onClick={() => actions.open(doc)}>
          <BookOpen />
          {percent > 1 ? `继续阅读 · ${percent}%` : "开始阅读"}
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
            aria-label={doc.favorite ? "取消星标" : "加星标"}
            title={doc.favorite ? "取消星标" : "加星标"}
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
            aria-label={pinned ? "取消置顶" : "置顶到侧栏"}
            title={pinned ? "取消置顶" : "置顶到侧栏"}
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
                <Button size="sm" variant="outline" aria-label="更多操作" />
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
                      查看网页快照
                    </DropdownMenuItem>
                  )
                }
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <dl className="paper-fields">
          <dt>备注</dt>
          <dd>
            <Field doc={doc} name="remark" multiline />
          </dd>
          <dt>分类</dt>
          <dd>
            <FolderChips
              doc={doc}
              categories={categories}
              onNew={() => actions.newCategory([doc])}
            />
          </dd>
          <dt>标签</dt>
          <dd>
            <TagChips doc={doc} onAdd={() => actions.newTag([doc])} />
          </dd>
        </dl>
        <div className="paper-fields-heading">
          <h3>论文信息</h3>
          {m.lookup === "pending" && (
            <span className="text-xs text-muted-foreground">等待自动查找</span>
          )}
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            disabled={lookingUp}
            title="按 DOI、arXiv 编号或标题查找"
            onClick={() => {
              setLookingUp(true);
              void lookupPaper(doc).finally(() => setLookingUp(false));
            }}
          >
            {lookingUp ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            查找论文信息
          </Button>
        </div>
        <dl className="paper-fields">
          <FieldRow doc={doc} name="translatedTitle" />
          <dt>类型</dt>
          <dd>
            <Select
              value={m.itemType || ""}
              onValueChange={(value) => {
                if (value) void saveField(doc, "itemType", value);
              }}
            >
              <SelectTrigger size="sm" aria-label="论文类型" className="w-full">
                <SelectValue>
                  {m.itemType ? itemTypeLabels[m.itemType] : "未设置"}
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
          <dt>作者</dt>
          <dd>
            <AuthorChips doc={doc} />
          </dd>
          <FieldRow doc={doc} name="date" />
          <FieldRow doc={doc} name="venue" />
          <FieldRow doc={doc} name="venueShort" />
          <FieldRow doc={doc} name="doi" />
          <FieldRow doc={doc} name="arxiv" />
          <dt>链接</dt>
          <dd className="flex items-center gap-1">
            <Field doc={doc} name="url" />
            {link && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="打开论文主页"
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
          <dt>添加于</dt>
          <dd className="paper-field-static">
            {relativeTime(doc.createdAt)}
            {wasOpened(doc) && ` · 上次打开 ${relativeTime(doc.lastOpenedAt)}`}
          </dd>
        </dl>
        {(doc.noteCount > 0 ||
          doc.highlightCount > 0 ||
          doc.openQuestionCount > 0) && (
          <p className="paper-annotation-counts">
            {[
              doc.noteCount && `${doc.noteCount} 条批注`,
              doc.highlightCount && `${doc.highlightCount} 处划线`,
              doc.openQuestionCount && `${doc.openQuestionCount} 个问题待回答`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        <section className="paper-abstract">
          <div className="flex items-center justify-between">
            <h3>摘要</h3>
            <Button
              size={!editingAbstract && !m.abstract ? "icon-xs" : "xs"}
              variant="ghost"
              aria-label={!editingAbstract && !m.abstract ? "添加摘要" : undefined}
              title={!editingAbstract && !m.abstract ? "添加摘要" : undefined}
              onClick={() => setEditingAbstract(!editingAbstract)}
            >
              {editingAbstract ? "完成" : m.abstract ? "编辑" : <Plus />}
            </Button>
          </div>
          {editingAbstract ? (
            <Field doc={doc} name="abstract" multiline />
          ) : m.abstract ? (
            <>
              <p data-open={abstractOpen}>{m.abstract}</p>
              <Button
                size="xs"
                variant="link"
                className="px-0"
                onClick={() => setAbstractOpen(!abstractOpen)}
              >
                {abstractOpen ? "收起" : "展开全文"}
              </Button>
            </>
          ) : null}
        </section>
        <PaperAttachments key={doc.id} doc={doc} />
        <RelatedPapers doc={doc} />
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
      aria-label={index < creators.length ? "编辑作者" : "添加作者"}
      placeholder="姓, 名"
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
    <div className="paper-chips" aria-label="作者">
      {creators.map((c, index) =>
        editing === index ? (
          input(index, formatCreators([c]))
        ) : (
          <Chip
            key={index}
            label={creatorName(c)}
            title="单击复制，双击编辑"
            removeLabel={`删除作者 ${creatorName(c)}`}
            onClick={() => void copyText(creatorName(c), "已复制作者")}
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
          aria-label="添加作者"
          onClick={() => setEditing(creators.length)}
        >
          <Plus />
        </Button>
      )}
    </div>
  );
}

/** A removable capsule. */
function Chip({
  label,
  title,
  removeLabel,
  onClick,
  onDoubleClick,
  onRemove,
}: {
  label: string;
  title?: string;
  removeLabel: string;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onRemove: () => void;
}) {
  return (
    <span className="paper-chip">
      <Button
        size="xs"
        variant="ghost"
        title={title || label}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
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
    <div className="paper-chips paper-folder-chips" aria-label="分类">
      {doc.folders.map((folder) => (
        <Chip
          key={folder}
          label={folder.replaceAll("/", " / ")}
          title={`打开“${categoryLeaf(folder)}”`}
          removeLabel={`移出分类 ${folder}`}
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
              aria-label="加入分类"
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
            新建分类…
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
  return (
    <div className="paper-chips paper-tag-chips" aria-label="标签">
      {doc.tags.map((tag) => (
        <Chip
          key={tag}
          label={`#${tag}`}
          title={`查看带 #${tag} 的${doc.library === "books" ? "图书" : "论文"}`}
          removeLabel={`删除标签 ${tag}`}
          onClick={() => (onSelect ? onSelect(tag) : setView(`tag:${tag}`))}
          onRemove={() => void removeTag([doc], tag)}
        />
      ))}
      <Button
        size="icon-xs"
        variant="ghost"
        className="rounded-full"
        aria-label="添加标签"
        onClick={onAdd}
      >
        <Plus />
      </Button>
    </div>
  );
}
