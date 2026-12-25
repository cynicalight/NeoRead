import { use, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpen, FileText, Plus, Unlink } from "lucide-react";
import type { Document } from "@neoread/core";
import { api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { toast } from "sonner";
import { refreshLibrary, useReaderStore } from "./store";
import { authorsShort, paperYear } from "./papers/format";
import { patchPapers } from "./papers/actions";
import { DetailSuggestion } from "./DetailSuggestion";
import { SearchInput } from "./SearchInput";
import { t } from "./i18n";
import { RelatedNavigationContext } from "./related-navigation";
import {
  relatedCandidates,
  relatedSuggestions,
  relationLimit,
} from "./related-documents";

function Entry({ doc, reason }: { doc: Document; reason?: string }) {
  const book = doc.library === "books";
  const detail =
    reason ??
    [authorsShort(doc, 1), paperYear(doc.metadata)].filter(Boolean).join(" · ");
  return (
    <>
      {book ? <BookOpen /> : <FileText />}
      <span className="sr-only">{book ? t("图书") : t("论文")}</span>
      <span className="flex min-w-0 flex-col text-left">
        <span className="truncate">{doc.title}</span>
        {detail && (
          <span
            className="truncate text-xs text-muted-foreground"
            title={detail}
          >
            {detail}
          </span>
        )}
      </span>
    </>
  );
}

export function RelatedBack({ doc }: { doc: Document }) {
  const nav = use(RelatedNavigationContext);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (nav?.returning?.from === doc.id) return;
    button.current?.focus({ preventScroll: true });
  }, [doc.id, nav?.returning]);
  if (!nav?.back) return null;
  return (
    <Button
      ref={button}
      variant="ghost"
      size="icon-sm"
      className="absolute top-3 left-12 z-10 rounded-full bg-background"
      aria-label={t("返回上一份文献")}
      title={t("返回上一份文献")}
      onClick={nav.back}
    >
      <ArrowLeft />
    </Button>
  );
}

export function RelatedDocuments({ doc }: { doc: Document }) {
  const all = useReaderStore((s) => s.documents);
  const navigation = use(RelatedNavigationContext);
  const distinct = useReaderStore(
    (s) => s.libraryPreferences.papers?.notDuplicates,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [limit, setLimit] = useState(false);
  const origin = useRef<HTMLButtonElement>(null);
  const full = doc.related.length >= relationLimit;
  const linked = useMemo(() => {
    const ids = new Set(doc.related);
    return all.filter((d) => !d.deletedAt && ids.has(d.id) && d.id !== doc.id);
  }, [doc, all]);
  const suggestions = useMemo(
    () => (full ? [] : relatedSuggestions(doc, all, distinct)),
    [doc, all, full, distinct],
  );
  const candidates = relatedCandidates(doc, all, query);
  const limitLabel = t("每份文献最多关联 100 份，含回收站中的文献");
  useLayoutEffect(() => {
    if (navigation?.returning?.from === doc.id)
      (origin.current ?? heading.current)?.focus({ preventScroll: true });
  }, [navigation?.returning, doc.id]);

  async function change(target: Document, link: boolean) {
    if (saving) return;
    if (link && (full || target.related.length >= relationLimit)) {
      setLimit(true);
      return;
    }
    setSaving(true);
    setLimit(false);
    try {
      if (link) await api.relateDocuments(doc.id, target.id);
      else await api.unrelateDocuments(doc.id, target.id);
      setOpen(false);
      setQuery("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
    try {
      await refreshLibrary();
    } catch (e) {
      toast.error(
        t("刷新文献失败：{{message}}", {
          message: e instanceof Error ? e.message : String(e),
        }),
      );
    } finally {
      setSaving(false);
      heading.current?.focus({ preventScroll: true });
    }
  }
  async function dismiss(id: string) {
    setSaving(true);
    try {
      await patchPapers([
        [
          doc,
          {
            metadata: {
              dismissedRelated: [...(doc.metadata.dismissedRelated ?? []), id],
            },
          },
        ],
      ]);
    } finally {
      setSaving(false);
      heading.current?.focus({ preventScroll: true });
    }
  }
  const item = "paper-related-item !h-auto !py-1.5";
  return (
    <section className="paper-related">
      <div className="flex items-center justify-between">
        <h3 ref={heading} tabIndex={-1}>
          {t("相关文献")}
        </h3>
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            setLimit(false);
            if (!next) setQuery("");
          }}
        >
          <PopoverTrigger
            disabled={full || saving}
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t("关联文献")}
                title={full ? limitLabel : t("关联文献")}
              />
            }
          >
            <Plus />
          </PopoverTrigger>
          <PopoverContent
            initialFocus={input}
            align="end"
            className="w-80 max-w-[90vw] gap-1 p-2"
          >
            {full ? (
              <p className="p-2 text-xs">{limitLabel}</p>
            ) : (
              <>
                <SearchInput
                  icon
                  ref={input}
                  aria-label={t("搜索要关联的文献")}
                  placeholder={t("标题、作者、ISBN、DOI、arXiv ID…")}
                  value={query}
                  onChange={(e) => {
                    setLimit(false);
                    setQuery(e.target.value);
                  }}
                  onClear={() => setQuery("")}
                />
                {candidates.length > 0 && (
                  <ScrollArea className="max-h-[min(20rem,45vh)]">
                    {candidates.map((d) => (
                      <Button
                        key={d.id}
                        variant="ghost"
                        size="sm"
                        className={`${item} w-full`}
                        title={d.title}
                        disabled={saving}
                        onClick={() => void change(d, true)}
                      >
                        <Entry doc={d} />
                        {d.related.length >= relationLimit ? (
                          <span>{t("已达上限")}</span>
                        ) : (
                          <Plus className="ml-auto" />
                        )}
                      </Button>
                    ))}
                  </ScrollArea>
                )}
                {(limit || (query.trim() && !candidates.length)) && (
                  <p
                    role="status"
                    className="px-2 py-1.5 text-xs text-muted-foreground"
                  >
                    {limit ? limitLabel : t("没有可关联的文献")}
                  </p>
                )}
              </>
            )}
          </PopoverContent>
        </Popover>
      </div>
      {full && <p className="text-xs text-muted-foreground">{limitLabel}</p>}
      {linked.map((d) => (
        <div key={d.id} className="paper-related-row">
          <Button
            ref={navigation?.returning?.to === d.id ? origin : undefined}
            variant="ghost"
            size="sm"
            className={item}
            title={d.title}
            onClick={() => navigation?.visit(doc, d)}
          >
            <Entry doc={d} />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("取消关联 {{title}}", { title: d.title })}
            title={t("取消关联 {{title}}", { title: d.title })}
            disabled={saving}
            onClick={() => void change(d, false)}
          >
            <Unlink />
          </Button>
        </div>
      ))}
      {!!suggestions.length && (
        <div className="related-suggestions flex flex-col gap-2 pt-2">
          <h3>{t("可能有关")}</h3>
          {suggestions.map(({ doc: d, reason }) => (
            <DetailSuggestion
              key={d.id}
              dismissLabel={t("关闭推荐 {{title}}", { title: d.title })}
              dismiss={() => void dismiss(d.id)}
              disabled={saving}
            >
              <Button
                ref={navigation?.returning?.to === d.id ? origin : undefined}
                variant="ghost"
                size="sm"
                className={item}
                title={d.title}
                onClick={() => navigation?.visit(doc, d)}
              >
                <Entry doc={d} reason={reason} />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                className="mr-7"
                title={t("关联 {{title}}", { title: d.title })}
                aria-label={t("关联 {{title}}", { title: d.title })}
                disabled={saving}
                onClick={() => void change(d, true)}
              >
                <Plus />
              </Button>
            </DetailSuggestion>
          ))}
        </div>
      )}
    </section>
  );
}
