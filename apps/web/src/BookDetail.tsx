import { t } from "./i18n";
import { useState } from "react";
import {
  BookOpen,
  Check,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Star,
} from "lucide-react";
import type { Document, PaperMetadataField } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { Textarea } from "@neoread/ui/components/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { addTags, patchPapers, saveSectionPreferences } from "./papers/actions";
import { hasTag, togglePinned } from "./papers/model";
import { Field, MarkReadButton, TagChips } from "./papers/PaperDetail";
import { RelatedBack, RelatedDocuments } from "./RelatedDocuments";
import { useDetailScroll } from "./related-navigation";
import { relativeTime, wasOpened } from "./papers/format";
import { CategoryDialog } from "./papers/CategoryDialog";
import { displayTitleTranslation, libraryTags } from "./library";
import { BookCoverImage } from "./book-cover";
import { ExpandToggle } from "./ExpandToggle";
import { BookMenuItems, type BookMenuActions } from "./BookMenu";
import { ExportDocumentDialog } from "./ExportDocumentDialog";
import { updateLibraryPreferences, useReaderStore } from "./store";

const bookFields = (): [PaperMetadataField, string, string?][] => [
  ["translatedTitle", t("译名"), t("添加译名")],
  ["publisher", t("出版社")],
  ["date", t("出版日期"), t("2024 或 2024-05-17")],
  ["isbn", "ISBN"],
  ["language", t("语言"), "zh-CN"],
];

export const saveBookDetailWidth = (detailWidth: number) =>
  void updateLibraryPreferences({
    books: {
      ...useReaderStore.getState().libraryPreferences.books,
      detailWidth,
    },
  });

/** The selected book's cover, details and the reader's own rating and notes. */
export function BookDetail({
  doc,
  actions,
  open,
  favorite,
  pages,
  onSelectTag,
}: {
  doc: Document;
  actions: Omit<BookMenuActions, "export">;
  open: (doc: Document) => void;
  favorite: (doc: Document) => void;
  pages?: number;
  onSelectTag?: (tag: string) => void;
}) {
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [editingDescription, setEditingDescription] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [exporting, setExporting] = useState(false);
  const documents = useReaderStore((s) => s.documents);
  const pinKey = `doc:${doc.id}`;
  const pinned = useReaderStore(
    (s) => !!s.libraryPreferences.books?.pinned?.includes(pinKey),
  );
  const showBilingualTitles = useReaderStore(
    (s) => s.libraryPreferences.showBilingualTitles === true,
  );
  const translated = showBilingualTitles
    ? displayTitleTranslation(doc)
    : undefined;
  const m = doc.metadata;
  const descriptionLabel = editingDescription
    ? t("完成")
    : m.abstract
      ? t("编辑简介")
      : t("添加简介");
  const percent = Math.round(doc.percentage * 100);
  return (
    <aside
      ref={useDetailScroll(doc.id)}
      className="paper-detail book-detail"
      aria-label={t("图书详情")}
    >
      <RelatedBack doc={doc} />
      {exporting && (
        <ExportDocumentDialog
          key={doc.id}
          documents={[doc]}
          onClose={() => setExporting(false)}
        />
      )}
      {tagging && (
        <CategoryDialog
          kind="tag"
          itemLabel={t("本图书")}
          count={1}
          suggestions={libraryTags(documents).filter(
            (tag) => !hasTag(doc, tag),
          )}
          onClose={() => setTagging(false)}
          onSave={async (names) => {
            await addTags([doc], names);
            return true;
          }}
        />
      )}
      <MarkReadButton key={doc.id} doc={doc} />
      <div className="paper-detail-body">
        <div className="book-detail-cover">
          <BookCoverImage doc={doc} />
        </div>
        <Textarea
          key={`${doc.id}:${doc.title}`}
          rows={1}
          aria-label={t("标题")}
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
        <Button className="paper-detail-open" onClick={() => open(doc)}>
          <BookOpen />
          {percent > 1
            ? t("继续阅读 · {{percent}}%", { percent })
            : t("开始阅读")}
        </Button>
        <div className="paper-detail-actions book-detail-actions">
          <Button
            size="sm"
            variant="outline"
            aria-label={doc.favorite ? t("取消收藏") : t("收藏文档")}
            title={doc.favorite ? t("取消收藏") : t("收藏文档")}
            aria-pressed={doc.favorite}
            onClick={() => favorite(doc)}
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
              void saveSectionPreferences("books", (p) =>
                togglePinned(p, pinKey),
              )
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
              <BookMenuItems
                kind="dropdown"
                doc={doc}
                actions={{ ...actions, export: () => setExporting(true) }}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <dl className="paper-fields">
          <dt>{t("评分")}</dt>
          <dd>
            <Rating doc={doc} />
          </dd>
          <dt>{t("备注")}</dt>
          <dd>
            <Field doc={doc} name="remark" multiline />
          </dd>
          <dt>{t("标签")}</dt>
          <dd>
            <TagChips
              doc={doc}
              onAdd={() => setTagging(true)}
              onSelect={onSelectTag}
            />
          </dd>
        </dl>
        <div className="paper-fields-heading">
          <h3>{t("图书信息")}</h3>
        </div>
        <dl className="paper-fields">
          <dt>{t("作者")}</dt>
          <dd>
            <Input
              key={`${doc.id}:${doc.author}`}
              aria-label={t("作者")}
              placeholder="—"
              className="paper-field-input"
              defaultValue={doc.author}
              maxLength={200}
              onBlur={(e) => {
                const author = e.currentTarget.value.trim();
                if (author !== doc.author)
                  void patchPapers([[doc, { author }]]);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.value = doc.author;
                  e.currentTarget.blur();
                }
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
            />
          </dd>
          {bookFields().map(([name, label, placeholder]) => (
            <BookField
              key={name}
              doc={doc}
              name={name}
              label={label}
              placeholder={placeholder}
            />
          ))}
          {doc.type === "pdf" && (
            <>
              <dt>{t("页数")}</dt>
              <dd className="paper-field-static">
                {pages && pages > 0 ? t("{{count}} 页", { count: pages }) : "—"}
              </dd>
            </>
          )}
          <dt>{t("文件")}</dt>
          <dd className="paper-field-static">
            {doc.type.toUpperCase()} · {(doc.size / 1024 / 1024).toFixed(1)} MB
          </dd>
          <dt>{t("进度")}</dt>
          <dd className="paper-field-static">{percent}%</dd>
          <dt>{t("添加于")}</dt>
          <dd className="paper-field-static">
            {relativeTime(doc.createdAt)}
            {wasOpened(doc) &&
              ` · ${t("上次打开 {{time}}", { time: relativeTime(doc.lastOpenedAt) })}`}
          </dd>
        </dl>
        {(doc.noteCount > 0 ||
          doc.highlightCount > 0 ||
          doc.openQuestionCount > 0) && (
          <p className="paper-annotation-counts">
            {[
              doc.noteCount && t("{{count}} 条批注", { count: doc.noteCount }),
              doc.highlightCount &&
                t("{{count}} 处划线", { count: doc.highlightCount }),
              doc.openQuestionCount &&
                t("{{count}} 个问题待回答", { count: doc.openQuestionCount }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        <section className="paper-abstract">
          <div className="flex items-center justify-between">
            <h3>{t("简介")}</h3>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={descriptionLabel}
              title={descriptionLabel}
              onClick={() => setEditingDescription(!editingDescription)}
            >
              {editingDescription ? (
                <Check />
              ) : m.abstract ? (
                <Pencil />
              ) : (
                <Plus />
              )}
            </Button>
          </div>
          {editingDescription ? (
            <Field doc={doc} name="abstract" label={t("简介")} multiline />
          ) : m.abstract ? (
            <>
              <p data-open={descriptionOpen}>{m.abstract}</p>
              <ExpandToggle
                open={descriptionOpen}
                onOpenChange={setDescriptionOpen}
              />
            </>
          ) : null}
        </section>
        <RelatedDocuments doc={doc} />
      </div>
    </aside>
  );
}

function BookField({
  doc,
  name,
  label,
  placeholder,
}: {
  doc: Document;
  name: PaperMetadataField;
  label: string;
  placeholder?: string;
}) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <Field doc={doc} name={name} label={label} placeholder={placeholder} />
      </dd>
    </>
  );
}

/** Five stars; choosing the current score again clears it. */
function Rating({ doc }: { doc: Document }) {
  const rating = doc.metadata.rating ?? 0;
  const [hover, setHover] = useState(0);
  const shown = hover || rating;
  return (
    <div
      className="book-rating"
      role="radiogroup"
      aria-label={t("评分")}
      onPointerLeave={() => setHover(0)}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Button
          key={n}
          size="icon-xs"
          variant="ghost"
          role="radio"
          aria-checked={rating === n}
          aria-label={t("{{count}} 星", { count: n })}
          title={rating === n ? t("清除评分") : t("{{count}} 星", { count: n })}
          onPointerEnter={() => setHover(n)}
          onClick={() =>
            void patchPapers([
              [doc, { metadata: { rating: rating === n ? 0 : n } }],
            ])
          }
        >
          <Star
            className={n <= shown ? "fill-current text-amber-500" : undefined}
          />
        </Button>
      ))}
    </div>
  );
}
