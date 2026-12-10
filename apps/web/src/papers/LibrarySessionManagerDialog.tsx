import { useMemo, useState } from "react";
import { LoaderCircle, MessageSquare, Trash2 } from "lucide-react";
import type { Document, LibraryChatSession } from "@neoread/core";
import { Badge } from "@neoread/ui/components/badge";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { SearchInput } from "../SearchInput";
import { toast } from "sonner";

function formatSessionDate(value: string) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(time));
}

function sessionPaperSummary(
  session: LibraryChatSession,
  docsById: Map<string, Document>,
) {
  if (session.scope.mode === "all") return "全部论文";
  if (session.scope.label) return session.scope.label;
  if (session.scope.documentIds?.length) {
    const titles = session.scope.documentIds
      .map((id) => docsById.get(id)?.title)
      .filter((title): title is string => !!title);
    if (titles.length) {
      return titles.length > 2
        ? `${titles.slice(0, 2).join("、")} 等 ${titles.length} 篇`
        : titles.join("、");
    }
    return `${session.scope.documentIds.length} 篇论文`;
  }
  const parts = [
    session.scope.folder && `分类：${session.scope.folder}`,
    session.scope.smartCategoryId && "智能分类",
    ...(session.scope.tags ?? []).map((tag) => `#${tag}`),
  ].filter(Boolean);
  return parts.join(" · ") || "筛选范围";
}

export function LibrarySessionManagerDialog({
  open,
  onOpenChange,
  sessions,
  currentId,
  documents,
  onSelect,
  onDeleteMany,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: LibraryChatSession[];
  currentId: string;
  documents: Document[];
  onSelect: (id: string) => void;
  onDeleteMany: (ids: string[]) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);

  const docsById = useMemo(
    () => new Map(documents.map((doc) => [doc.id, doc])),
    [documents],
  );
  // Only manage persisted sessions (exclude unsaved local draft with empty createdAt/updatedAt).
  const savedSessions = useMemo(
    () => sessions.filter((s) => !s.id.startsWith("draft:")),
    [sessions],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return savedSessions;
    return savedSessions.filter((session) => {
      if (session.title.toLowerCase().includes(q)) return true;
      if (session.scope.label?.toLowerCase().includes(q)) return true;
      if (session.scope.folder?.toLowerCase().includes(q)) return true;
      if (session.scope.tags?.some((tag) => tag.toLowerCase().includes(q)))
        return true;
      if (
        session.scope.documentIds?.some((id) => {
          const doc = docsById.get(id);
          return (
            doc?.title.toLowerCase().includes(q) ||
            doc?.metadata.translatedTitle?.toLowerCase().includes(q)
          );
        })
      )
        return true;
      return false;
    });
  }, [savedSessions, query, docsById]);

  const deletableVisible = useMemo(
    () => filtered.filter((s) => s.latestRun?.status !== "running"),
    [filtered],
  );
  const selectedIds = useMemo(
    () => [...selected].filter((id) => deletableVisible.some((s) => s.id === id)),
    [selected, deletableVisible],
  );

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const deleteSelected = async () => {
    if (!selectedIds.length || deleting) return;
    setDeleting(true);
    try {
      await onDeleteMany(selectedIds);
      setSelected(new Set());
      toast.success(`已删除 ${selectedIds.length} 个书库会话`);
    } catch (error) {
      toast.error((error as Error).message || "删除会话失败");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setQuery("");
          setSelected(new Set());
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare className="size-4" aria-hidden="true" />
            全部书库会话
          </DialogTitle>
          <DialogDescription>
            按标题、分类、标签或涉及论文搜索所有书库会话，支持批量清理。
          </DialogDescription>
        </DialogHeader>
        <SearchInput
          aria-label="搜索书库会话"
          placeholder="搜索会话标题、论文标题或标签…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
        />
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>共 {filtered.length} 个会话</span>
          {deletableVisible.length > 0 && (
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  setSelected(
                    selectedIds.length === deletableVisible.length
                      ? new Set()
                      : new Set(deletableVisible.map((s) => s.id)),
                  )
                }
              >
                {selectedIds.length === deletableVisible.length
                  ? "取消全选"
                  : "全选"}
              </Button>
              {selectedIds.length > 0 && (
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={deleting}
                  onClick={() => void deleteSelected()}
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                  删除所选 ({selectedIds.length})
                </Button>
              )}
            </div>
          )}
        </div>
        <div className="max-h-80 space-y-1 overflow-auto pr-0.5">
          {filtered.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {savedSessions.length === 0 ? "暂无已保存的书库会话" : "没有匹配的会话"}
            </p>
          ) : (
            filtered.map((session) => {
              const running = session.latestRun?.status === "running";
              const active = session.id === currentId;
              const summary = sessionPaperSummary(session, docsById);
              return (
                <div
                  key={session.id}
                  className={`flex items-center gap-2 rounded-md border px-2.5 py-2 text-sm transition-colors ${
                    active
                      ? "border-primary/40 bg-muted/60"
                      : "border-border/60 hover:bg-muted/40"
                  }`}
                >
                  <Checkbox
                    aria-label={`选择会话 ${session.title || "未命名会话"}`}
                    disabled={running || deleting}
                    checked={selected.has(session.id)}
                    onCheckedChange={() => toggle(session.id)}
                  />
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => {
                      onSelect(session.id);
                      onOpenChange(false);
                    }}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">
                        {session.title || "未命名会话"}
                      </span>
                      {running && (
                        <Badge
                          variant="secondary"
                          className="shrink-0 gap-1 px-1.5 py-0 text-[10px]"
                        >
                          <LoaderCircle
                            className="size-2.5 animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                          运行中
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="truncate" title={summary}>
                        {summary}
                      </span>
                      {session.updatedAt && (
                        <span className="shrink-0">
                          · {formatSessionDate(session.updatedAt)}
                        </span>
                      )}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
