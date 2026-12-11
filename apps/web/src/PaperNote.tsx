import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Check, ListPlus, Maximize2, RefreshCw } from "lucide-react";
import { neoreadLink, type Annotation } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@neoread/ui/components/dialog";
import { toast } from "sonner";
import { annotationDigest } from "./notes-export";
import { registerTabCloseGuard } from "./document-tab-guards";
import { getPaperNote } from "./paper-note-state";
import { PaperNoteRichEditor } from "./PaperNoteRichEditor";
import { appendNoteMarkdown } from "./note-images";
import {
  clearNoteAssetCache,
  fetchDocumentNoteLink,
  noteLinkFileName,
  type ObsidianNoteLink,
} from "./obsidian-note-api";

const statusLabels = {
  loading: "读取中…",
  "load-error": "读取失败",
  dirty: "待保存",
  saving: "保存中…",
  saved: "已保存",
};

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
  const [obsidianLink, setObsidianLink] = useState<ObsidianNoteLink | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [assetVersion, setAssetVersion] = useState(0);
  const expandButton = useRef<HTMLButtonElement>(null);
  const uploads = useRef(0);
  const lastFocusRefresh = useRef(0);
  const unavailable = status === "loading" || status === "load-error";
  const savedBody = status === "saved" ? body : null;
  useEffect(() => {
    void note.load().catch(() => {});
  }, [note]);
  useEffect(() => {
    setObsidianLink(null);
  }, [documentId]);
  useEffect(() => {
    if (savedBody === null) return;
    const controller = new AbortController();
    void fetchDocumentNoteLink(documentId, controller.signal).then((link) => {
      if (!controller.signal.aborted) setObsidianLink(link);
    });
    return () => controller.abort();
  }, [documentId, savedBody]);
  useEffect(() => {
    if (!active) return;
    const syncOnFocus = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFocusRefresh.current < 800) return;
      lastFocusRefresh.current = now;
      if (note.hasPending()) return;
      void note.reload({ silent: true }).catch(() => {});
    };
    window.addEventListener("focus", syncOnFocus);
    document.addEventListener("visibilitychange", syncOnFocus);
    return () => {
      window.removeEventListener("focus", syncOnFocus);
      document.removeEventListener("visibilitychange", syncOnFocus);
    };
  }, [active, note]);
  useEffect(() => {
    if (active) return;
    setExpanded(false);
    if (note.hasPending()) void note.flush().catch(() => {});
  }, [active, note]);
  useEffect(
    () =>
      registerTabCloseGuard(documentId, () =>
        note.getSnapshot().status === "saving"
          ? { blocked: true, message: "论文笔记正在保存，请保存完成后再关闭。" }
          : uploads.current
            ? { message: "论文笔记中的图片仍在上传，关闭后可能丢失。" }
            : note.hasPending()
              ? { message: "论文笔记还有未保存的修改，关闭后可能丢失。" }
              : null,
      ),
    [documentId, note],
  );
  const save = () => void note.flush().catch(() => {});
  const refreshFromObsidian = () => {
    if (refreshing || note.hasPending()) return;
    setRefreshing(true);
    clearNoteAssetCache(documentId);
    setAssetVersion((v) => v + 1);
    void note
      .reload({ silent: false })
      .catch(() => {
        toast.error("刷新笔记失败");
      })
      .finally(() => setRefreshing(false));
  };
  const obsidianBar = obsidianLink?.linked ? (
    <div className="obsidian-sync-bar" role="status">
      <div
        className="obsidian-sync-info"
        title={obsidianLink.filePath || obsidianLink.relativePath || undefined}
      >
        <span className="obsidian-sync-dot" aria-hidden="true" />
        <span className="obsidian-sync-label">
          已同步 Obsidian · {noteLinkFileName(obsidianLink)}
        </span>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        className="obsidian-sync-refresh"
        aria-label="刷新 Obsidian 笔记"
        title={
          note.hasPending()
            ? "请先保存当前本地修改后再刷新"
            : "从 Obsidian 拉取最新内容"
        }
        disabled={
          refreshing || unavailable || status === "dirty" || status === "saving"
        }
        onClick={refreshFromObsidian}
      >
        <RefreshCw className={refreshing ? "size-3 animate-spin" : "size-3"} />
      </Button>
    </div>
  ) : null;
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
            {statusLabels[status]}：{error}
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
            重试
          </Button>
        </>
      ) : (
        statusLabels[status]
      )}
    </div>
  );
  const excerpt = (
    <Button
      size="xs"
      variant="ghost"
      disabled={unavailable || !digest}
      title={digest ? undefined : "所有批注都已摘录"}
      onClick={() => {
        note.edit(
          body.trimEnd() ? `${body.trimEnd()}\n\n${digest}\n` : `${digest}\n`,
        );
        save();
      }}
    >
      <ListPlus />
      摘录批注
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
      <div className="paper-note">
        {active && !expanded && (
          <PaperNoteRichEditor
            key={documentId}
            {...imageProps}
            body={body}
            disabled={unavailable}
            onChange={note.edit}
            onBlur={save}
            enablePreview
            defaultPreview={Boolean(obsidianLink?.linked)}
            assetVersion={assetVersion}
            header={obsidianBar}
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
                      aria-label="展开论文笔记"
                      title="展开编辑"
                    />
                  }
                >
                  <Maximize2 />
                </DialogTrigger>
                <Button
                  size="icon-sm"
                  className="rounded-full"
                  aria-label="保存"
                  title="保存"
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
      <DialogContent className="paper-note-dialog" finalFocus={expandButton}>
        <DialogHeader>
          <DialogTitle>论文笔记</DialogTitle>
        </DialogHeader>
        {expanded && active && (
          <PaperNoteRichEditor
            key={documentId}
            {...imageProps}
            body={body}
            disabled={unavailable}
            onChange={note.edit}
            onBlur={save}
            enablePreview
            defaultPreview={Boolean(obsidianLink?.linked)}
            assetVersion={assetVersion}
            header={obsidianBar}
            besideTabs={excerpt}
            actions={
              <>
                {feedback}
                <Button
                  size="icon-sm"
                  className="rounded-full"
                  aria-label="保存并收起"
                  title="保存并收起"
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
