import { t } from "./i18n";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import { Check, ListPlus, Maximize2 } from "lucide-react";
import { neoreadLink, parseNeoReadLink, type Annotation } from "@neoread/core";
import { toast } from "sonner";
import { openLinkTarget } from "./store";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@neoread/ui/components/dialog";
import { annotationDigest } from "./notes-export";
import { registerTabCloseGuard } from "./document-tab-guards";
import { getPaperNote } from "./paper-note-state";
import { PaperNoteRichEditor } from "./PaperNoteRichEditor";
import { appendNoteMarkdown } from "./note-images";

const statusLabels = () => ({
  loading: t("读取中…"),
  "load-error": t("读取失败"),
  dirty: t("待保存"),
  saving: t("保存中…"),
  saved: t("已保存"),
});

export function PaperNote({
  documentId,
  annotations,
  active = true,
}: {
  documentId: string;
  annotations: Annotation[];
  active?: boolean;
}) {
  const note = useMemo(() => getPaperNote(documentId), [documentId]);
  const { body, status, error } = useSyncExternalStore(
    note.subscribe,
    note.getSnapshot,
  );
  const [expanded, setExpanded] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const uploads = useRef(0);
  const unavailable = status === "loading" || status === "load-error";
  useEffect(() => {
    void note.load().catch(() => {});
  }, [note]);
  useEffect(() => {
    if (active) return;
    setExpanded(false);
    if (note.hasPending()) void note.flush().catch(() => {});
  }, [active, note]);
  useEffect(
    () =>
      registerTabCloseGuard(documentId, () =>
        note.getSnapshot().status === "saving"
          ? {
              blocked: true,
              message: t("论文笔记正在保存，请保存完成后再关闭。"),
            }
          : uploads.current
            ? { message: t("论文笔记中的图片仍在上传，关闭后可能丢失。") }
            : note.hasPending()
              ? { message: t("论文笔记还有未保存的修改，关闭后可能丢失。") }
              : null,
      ),
    [documentId, note],
  );
  const save = () => void note.flush().catch(() => {});
  const openSource = async (event: MouseEvent) => {
    if (
      !(event.target instanceof Element) ||
      window.getSelection()?.isCollapsed === false
    )
      return;
    const href = event.target.closest<HTMLElement>(
      ".paper-note-rich [data-note-link]",
    )?.dataset.noteLink;
    const target = href && parseNeoReadLink(href);
    if (!target) return;
    try {
      if (!(await openLinkTarget(target))) {
        toast.error(t("找不到这份文档，可能已经被删除了"));
        return;
      }
      save();
      setExpanded(false);
    } catch (error) {
      toast.error((error as Error).message);
    }
  };
  // Expanding or collapsing swaps editors; an upload outlives the one it began in.
  const imageProps = {
    documentId,
    onUploadingChange: (uploading: boolean) => {
      uploads.current += uploading ? 1 : -1;
    },
    onOrphanedImage: (markdown: string) => {
      note.edit(appendNoteMarkdown(note.getSnapshot().body, markdown));
      save();
    },
  };
  const digest = unavailable
    ? ""
    : annotationDigest(annotations, body, (a) =>
        neoreadLink({ id: documentId, annotation: a.id }),
      );
  const feedback = (
    <div className="paper-note-status" aria-live="polite">
      {error ? (
        <>
          <span role="alert">
            {t("{{status}}：{{error}}", {
              status: statusLabels()[status],
              error,
            })}
          </span>
          <Button
            variant="link"
            size="xs"
            onClick={() =>
              void (status === "load-error" ? note.load() : note.flush()).catch(
                () => {},
              )
            }
          >
            {t("重试")}
          </Button>
        </>
      ) : (
        statusLabels()[status]
      )}
    </div>
  );
  const excerpt = (
    <Button
      size="xs"
      variant="ghost"
      disabled={unavailable || !digest}
      title={digest ? undefined : t("所有批注都已摘录")}
      onClick={() => {
        note.edit(
          body.trimEnd() ? `${body.trimEnd()}\n\n${digest}\n` : `${digest}\n`,
        );
        save();
      }}
    >
      <ListPlus />
      {t("摘录批注")}
    </Button>
  );
  return (
    <Dialog
      open={expanded && active}
      onOpenChange={(value) => {
        setExpanded(value);
        if (!value) save();
      }}
    >
      <div className="paper-note" onClick={openSource}>
        {active && !expanded && (
          <PaperNoteRichEditor
            key={documentId}
            {...imageProps}
            body={body}
            disabled={unavailable}
            onChange={note.edit}
            onBlur={save}
            besideTabs={excerpt}
            actions={
              <>
                {feedback}
                <DialogTrigger
                  render={
                    <Button
                      ref={expandButton}
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("展开论文笔记")}
                      title={t("展开编辑")}
                    />
                  }
                >
                  <Maximize2 />
                </DialogTrigger>
                <Button
                  size="icon-sm"
                  className="rounded-full"
                  aria-label={t("保存")}
                  title={t("保存")}
                  disabled={unavailable}
                  onClick={save}
                >
                  <Check className="size-3.5" />
                </Button>
              </>
            }
            toolbarPlacement="bottom"
          />
        )}
      </div>
      <DialogContent
        className="paper-note-dialog"
        finalFocus={expandButton}
        onClick={openSource}
      >
        <DialogHeader>
          <DialogTitle>{t("论文笔记")}</DialogTitle>
        </DialogHeader>
        {expanded && active && (
          <PaperNoteRichEditor
            key={documentId}
            {...imageProps}
            body={body}
            disabled={unavailable}
            onChange={note.edit}
            onBlur={save}
            besideTabs={excerpt}
            actions={
              <>
                {feedback}
                <Button
                  size="icon-sm"
                  className="rounded-full"
                  aria-label={t("保存并收起")}
                  title={t("保存并收起")}
                  onClick={() => {
                    save();
                    setExpanded(false);
                  }}
                >
                  <Check className="size-3.5" />
                </Button>
              </>
            }
            toolbarPlacement="bottom"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
