import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  ExternalLink,
  FolderPlus,
  Languages,
  Loader2,
  Plus,
  RefreshCw,
} from "lucide-react";
import { api, type PaperReference } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import { toast } from "sonner";
import { openLibraryDocument, useReaderStore } from "../store";
import { openExternalLink } from "../reading-links";
import { addToCategory, importReference } from "./actions";
import { creatorName, paperLink } from "./format";
import { paperCategories } from "./model";

function needsTranslation(paper: PaperReference) {
  return (
    !paper.metadata.translatedTitle ||
    Boolean(paper.metadata.abstract && !paper.translatedAbstract)
  );
}

/** A citation identifies a paper; its metadata and translations stay local once read. */
export function PaperReferenceDialog({
  documentId,
  label,
  onClose,
}: {
  documentId: string;
  label: string;
  onClose: () => void;
}) {
  const [paper, setPaper] = useState<PaperReference>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [translating, setTranslating] = useState(false);
  const [translationError, setTranslationError] = useState("");
  const [adding, setAdding] = useState(false);
  const importPending = useRef(false);
  const [folder, setFolder] = useState("");
  const [moving, setMoving] = useState(false);
  const [importedId, setImportedId] = useState("");
  const [showAllAuthors, setShowAllAuthors] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const documents = useReaderStore((s) => s.documents);
  const preferences = useReaderStore((s) => s.libraryPreferences);
  const categories = paperCategories(
    preferences.papers || {},
    documents.filter((d) => d.library === "papers"),
  );
  const stored = documents.find(
    (d) => d.id === (importedId || paper?.documentId),
  );

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setPaper(undefined);
    setImportedId("");
    setLoading(true);
    setError("");
    setTranslationError("");
    setTranslating(false);
    void api
      .lookupPaperReference(documentId, label, request.signal)
      .then(async (value) => {
        if (request.signal.aborted) return;
        setPaper(value);
        setLoading(false);
        if (value.canTranslate && value.title && needsTranslation(value)) {
          setTranslating(true);
          try {
            const translated = await api.translatePaperReference(
              documentId,
              value.reference,
              request.signal,
            );
            if (!request.signal.aborted) setPaper(translated);
          } catch (e) {
            if (!request.signal.aborted)
              setTranslationError((e as Error).message);
          } finally {
            if (!request.signal.aborted) setTranslating(false);
          }
        }
      })
      .catch((e) => {
        if (!request.signal.aborted) {
          setError((e as Error).message);
          setLoading(false);
        }
      });
    return () => request.abort();
  }, [documentId, label, revision]);

  const retryTranslation = async () => {
    if (!paper || translating || !controller.current) return;
    const signal = controller.current.signal;
    setTranslating(true);
    setTranslationError("");
    try {
      const result = await api.translatePaperReference(
        documentId,
        paper.reference,
        signal,
      );
      if (!signal.aborted) setPaper(result);
    } catch (e) {
      if (!signal.aborted) setTranslationError((e as Error).message);
    } finally {
      if (!signal.aborted) setTranslating(false);
    }
  };
  const add = async () => {
    if (!paper || importPending.current) return;
    const ref = paper.metadata.arxiv || paper.metadata.doi || paper.title;
    if (!ref) return;
    importPending.current = true;
    setAdding(true);
    try {
      const doc = await importReference(ref, folder ? `folder:${folder}` : "");
      if (controller.current?.signal.aborted) return;
      setImportedId(doc.id);
      toast.success("已添加到文库");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      importPending.current = false;
      if (!controller.current?.signal.aborted) setAdding(false);
    }
  };
  const authors = paper?.metadata.creators?.map(creatorName) || [];
  const link = paper ? paperLink(paper.metadata) : "";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto scrollbar-none sm:max-w-3xl"
        aria-busy={loading}
      >
        <DialogHeader>
          <DialogTitle>参考文献</DialogTitle>
          <DialogDescription className="sr-only">
            论文信息、原文与中文摘要及文库操作
          </DialogDescription>
        </DialogHeader>
        {loading && (
          <p
            className="flex items-center gap-2 text-muted-foreground"
            role="status"
          >
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            正在读取论文信息…
          </p>
        )}
        {error && (
          <div role="alert" className="grid gap-2">
            <p>{error}</p>
            <Button
              variant="outline"
              className="w-fit"
              onClick={() => setRevision((n) => n + 1)}
            >
              <RefreshCw />
              重试
            </Button>
          </div>
        )}
        {paper && (
          <>
            <blockquote className="rounded-md bg-muted p-3 text-sm leading-relaxed break-words whitespace-pre-wrap">
              {paper.reference}
            </blockquote>
            <div className="flex flex-wrap items-center gap-2">
              {stored ? (
                <Button
                  onClick={() =>
                    void openLibraryDocument(stored)
                      .then((opened) => {
                        if (opened) onClose();
                      })
                      .catch((e) => toast.error(e.message))
                  }
                >
                  <BookOpen />
                  立即阅读
                </Button>
              ) : (
                <Button
                  onClick={() => void add()}
                  disabled={adding || !paper.title}
                >
                  {adding ? (
                    <Loader2 className="animate-spin motion-reduce:animate-none" />
                  ) : (
                    <Plus />
                  )}
                  {adding ? "正在添加…" : "添加到文库"}
                </Button>
              )}
              {categories.length > 0 &&
                (!stored || stored.library === "papers") && (
                  <Select
                    value={folder || "none"}
                    onValueChange={(value) =>
                      setFolder(value === "none" ? "" : value || "")
                    }
                    disabled={adding || moving}
                  >
                    <SelectTrigger className="w-40" aria-label="论文分类">
                      <SelectValue>
                        {folder ? folder.replaceAll("/", " / ") : "选择分类"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">不放入分类</SelectItem>
                      {categories.map((name) => (
                        <SelectItem key={name} value={name}>
                          {name.replaceAll("/", " / ")}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              {stored?.library === "papers" && folder && (
                <Button
                  variant="outline"
                  disabled={moving || stored.folders.includes(folder)}
                  onClick={() => {
                    setMoving(true);
                    void addToCategory([stored], folder)
                      .then((count) => {
                        if (count) toast.success("已加入分类");
                      })
                      .finally(() => {
                        if (!controller.current?.signal.aborted)
                          setMoving(false);
                      });
                  }}
                >
                  <FolderPlus />
                  加入分类
                </Button>
              )}
              {link && (
                <Button variant="ghost" onClick={() => openExternalLink(link)}>
                  <ExternalLink />
                  论文主页
                </Button>
              )}
            </div>
            {stored && (
              <p className="text-xs text-muted-foreground">
                已添加到文库
                {stored.folders.length > 0 && ` · ${stored.folders.join("、")}`}
              </p>
            )}
            {paper.lookupError && (
              <div className="grid gap-2" role="alert">
                <p className="text-muted-foreground">{paper.lookupError}</p>
                <Button
                  variant="outline"
                  className="w-fit"
                  onClick={() => setRevision((n) => n + 1)}
                >
                  <RefreshCw />
                  重新查询
                </Button>
              </div>
            )}
            {paper.title && (
              <section className="grid gap-2">
                <h3 className="font-medium">标题</h3>
                <p className="leading-relaxed">{paper.title}</p>
                {paper.metadata.translatedTitle && (
                  <p
                    className="leading-relaxed text-muted-foreground"
                    lang="zh-CN"
                  >
                    {paper.metadata.translatedTitle}
                  </p>
                )}
              </section>
            )}
            {authors.length > 0 && (
              <section className="grid gap-2">
                <h3 className="font-medium">作者</h3>
                <p className="leading-relaxed">
                  {(showAllAuthors ? authors : authors.slice(0, 3)).join("、")}
                  {authors.length > 3 && (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => setShowAllAuthors((v) => !v)}
                    >
                      {showAllAuthors
                        ? "收起"
                        : `及其他 ${authors.length - 3} 人`}
                    </Button>
                  )}
                </p>
              </section>
            )}
            {paper.title && (
              <section className="grid gap-2">
                <h3 className="font-medium">摘要</h3>
                <p className="leading-relaxed whitespace-pre-wrap">
                  {paper.metadata.abstract || "数据源暂未提供摘要"}
                </p>
                {paper.translatedAbstract && (
                  <p
                    className="leading-relaxed whitespace-pre-wrap text-muted-foreground"
                    lang="zh-CN"
                  >
                    {paper.translatedAbstract}
                  </p>
                )}
              </section>
            )}
            {paper.title && (
              <div className="grid justify-items-start gap-2">
                {translating ? (
                  <p
                    className="flex items-center gap-2 text-xs text-muted-foreground"
                    role="status"
                  >
                    <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
                    正在翻译标题与摘要…
                  </p>
                ) : (
                  paper.canTranslate &&
                  needsTranslation(paper) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void retryTranslation()}
                    >
                      <Languages />
                      {translationError ? "重试翻译" : "翻译标题与摘要"}
                    </Button>
                  )
                )}
                {!paper.canTranslate &&
                  !paper.lookupError &&
                  needsTranslation(paper) && (
                    <p className="text-xs text-muted-foreground">
                      配置翻译模型后可查看中文译文
                    </p>
                  )}
                {translationError && (
                  <p role="alert" className="text-xs text-muted-foreground">
                    {translationError}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
