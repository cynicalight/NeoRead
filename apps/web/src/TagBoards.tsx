import { t } from "./i18n";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RelatedNavigationContext } from "./related-navigation";
import {
  ArrowLeft,
  LayoutGrid,
  List,
  Pencil,
  Save,
  Tags,
  Trash2,
} from "lucide-react";
import type { Document, Processing, TagBoard } from "@neoread/core";
import { api } from "@neoread/api";
import { toast } from "sonner";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import { Input } from "@neoread/ui/components/input";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@neoread/ui/components/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@neoread/ui/components/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@neoread/ui/components/alert-dialog";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@neoread/ui/components/context-menu";
import { LibraryDocuments } from "./LibraryDocuments";
import {
  filterDocuments,
  initialFilters,
  libraryTags,
  matchTagBoard,
  sameTag,
  tagKey,
} from "./library";

export function TagBoards({
  documents,
  query,
  jobs,
  processingError,
  openDocument,
  favorite,
  onSettings,
  onOverview,
  onUsage,
  detailId,
  onDetail,
}: {
  documents: Document[];
  query: string;
  jobs: Processing[];
  processingError: string;
  openDocument: (doc: Document) => void;
  favorite: (doc: Document) => void;
  onSettings: () => void;
  onOverview: (doc: Document) => void;
  onUsage: (doc: Document) => void;
  detailId?: string | null;
  onDetail?: (id: string | null) => void;
}) {
  const [boards, setBoards] = useState<TagBoard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const navigation = use(RelatedNavigationContext);
  const saved = navigation?.returning?.panel.board;
  const [activeId, setActiveId] = useState<string | null>(
    saved?.activeId ?? null,
  );
  const [tags, setTags] = useState<string[]>(saved?.tags ?? []);
  const [match, setMatch] = useState<TagBoard["match"]>(saved?.match ?? "all");
  const [view, setView] = useState<"grid" | "list">(saved?.view ?? "grid");
  const registerPanel = navigation?.registerPanel;
  useLayoutEffect(
    () => registerPanel?.(() => ({ board: { activeId, tags, match, view } })),
    [registerPanel, activeId, tags, match, view],
  );
  const [editor, setEditor] = useState<{
    id?: string;
    name: string;
    tags: string[];
    match: TagBoard["match"];
  } | null>(null);
  const [removing, setRemoving] = useState<TagBoard | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const load = async () => {
    const serial = ++revision.current;
    setLoading(true);
    setError("");
    try {
      const saved = await api.tagBoards();
      if (mounted.current && serial === revision.current) setBoards(saved);
    } catch (e) {
      if (mounted.current && serial === revision.current)
        setError((e as Error).message);
    } finally {
      if (mounted.current && serial === revision.current) setLoading(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      ++revision.current;
    };
  }, []);
  const active = boards.find((b) => b.id === activeId);
  const changed =
    active &&
    (active.match !== match ||
      JSON.stringify(active.tags.map(tagKey).sort()) !==
        JSON.stringify([...tags].sort()));
  const options = libraryTags(documents);
  // Older boards saved JavaScript lowercase keys. Only fall back when a
  // saved key has no match under the current server case rules.
  const missing = new Set(boards.flatMap((board) => board.tags.map(tagKey)));
  for (const tag of options) missing.delete(tagKey(tag));
  const legacy = new Map<string, string>();
  if (missing.size) {
    for (const doc of documents)
      for (const tag of doc.tags) {
        const key = tag.toLowerCase();
        if (missing.has(key)) legacy.set(key, tag);
      }
  }
  for (const tag of [...tags, ...(editor?.tags ?? [])])
    if (!options.some((t) => sameTag(t, tag))) options.push(tag);
  const filtered = filterDocuments(
    matchTagBoard(documents, { tags, match }, legacy),
    query,
    initialFilters,
  );
  const choose = (board: TagBoard) => {
    setActiveId(board.id);
    setTags(board.tags.map(tagKey));
    setMatch(board.match);
  };
  const reset = () => {
    setActiveId(null);
    setTags([]);
    setMatch("all");
  };
  const save = async () => {
    if (!editor || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const body = {
        name: editor.name.trim(),
        tags: editor.tags,
        match: editor.match,
      };
      const board = editor.id
        ? await api.updateTagBoard(editor.id, body)
        : await api.createTagBoard(body);
      if (!mounted.current) return;
      ++revision.current;
      setBoards((current) =>
        editor.id
          ? current.map((b) => (b.id === board.id ? board : b))
          : [...current, board],
      );
      choose(board);
      setEditor(null);
      toast.success(t("看板已保存"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const remove = async () => {
    if (!removing || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await api.removeTagBoard(removing.id);
      if (!mounted.current) return;
      ++revision.current;
      setBoards((current) => current.filter((b) => b.id !== removing.id));
      if (activeId === removing.id) reset();
      setRemoving(null);
      toast.success(t("看板已删除"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const tagSelect = (value: string[], onChange: (tags: string[]) => void) => (
    <Select multiple value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={t("选择看板标签")}>
        <SelectValue>
          {value.length
            ? t("已选 {{count}} 个标签", { count: value.length })
            : t("选择标签")}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.length ? (
          options.map((tag) => (
            <SelectItem key={tagKey(tag)} value={tagKey(tag)}>
              {tag}
            </SelectItem>
          ))
        ) : (
          <p className="p-3 text-sm text-muted-foreground">
            {t("暂无标签，请先在文档信息中添加。")}
          </p>
        )}
      </SelectContent>
    </Select>
  );
  const matchSelect = (
    value: TagBoard["match"],
    onChange: (value: TagBoard["match"]) => void,
  ) => (
    <Select
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as TagBoard["match"]);
      }}
    >
      <SelectTrigger aria-label={t("标签匹配方式")}>
        <SelectValue>
          {value === "all" ? t("包含全部标签") : t("包含任一标签")}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{t("包含全部标签")}</SelectItem>
        <SelectItem value="any">{t("包含任一标签")}</SelectItem>
      </SelectContent>
    </Select>
  );
  return (
    <div className="tag-page">
      {error && (
        <div className="flex items-center gap-3 text-sm" role="alert">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t("重新加载看板")}
          </Button>
        </div>
      )}
      {loading ? (
        <p className="text-sm text-muted-foreground" role="status">
          {t("正在加载看板…")}
        </p>
      ) : (
        !active &&
        !error && (
          <section aria-label={t("已保存的看板")}>
            <h2 className="text-base font-medium mb-4">{t("已保存的看板")}</h2>
            {boards.length ? (
              <div className="tag-board-grid">
                {boards.map((board) => {
                  const matches = matchTagBoard(documents, board, legacy);
                  return (
                    <ContextMenu key={board.id}>
                      <ContextMenuTrigger
                        render={<article />}
                        className="tag-board-card"
                        onClick={(event) => {
                          if (
                            !(event.target as Element).closest(
                              ".tag-board-actions button",
                            )
                          )
                            choose(board);
                        }}
                      >
                        <div className="tag-board-card-header">
                          <Button
                            variant="ghost"
                            className="tag-board-title"
                            title={board.name}
                          >
                            <Tags />
                            <span>{board.name}</span>
                          </Button>
                          <div className="tag-board-actions">
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t("编辑看板 {{name}}", {
                                name: board.name,
                              })}
                              onClick={() =>
                                setEditor({
                                  ...board,
                                  tags: board.tags.map(tagKey),
                                })
                              }
                            >
                              <Pencil />
                            </Button>
                            <Button
                              variant="destructive-ghost"
                              size="icon-xs"
                              aria-label={t("删除看板 {{name}}", {
                                name: board.name,
                              })}
                              onClick={() => setRemoving(board)}
                            >
                              <Trash2 />
                            </Button>
                          </div>
                        </div>
                        <div className="document-badges">
                          {board.tags.map((tag) => (
                            <Badge key={tagKey(tag)} variant="secondary">
                              {tag}
                            </Badge>
                          ))}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {board.match === "all"
                            ? t("包含全部标签")
                            : t("包含任一标签")}{" "}
                          · {t("{{count}} 份文档", { count: matches.length })}
                        </p>
                        <ul className="tag-board-preview">
                          {matches.slice(0, 3).map((d) => (
                            <li key={d.id} title={d.title}>
                              {d.title}
                            </li>
                          ))}
                          {!matches.length && <li>{t("暂无匹配文档")}</li>}
                        </ul>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuItem
                          onClick={() =>
                            setEditor({
                              ...board,
                              tags: board.tags.map(tagKey),
                            })
                          }
                        >
                          <Pencil />
                          {t("编辑看板")}
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          variant="destructive"
                          onClick={() => setRemoving(board)}
                        >
                          <Trash2 />
                          {t("删除看板")}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("暂无看板。选择下方标签组合后保存。")}
              </p>
            )}
          </section>
        )
      )}
      <section
        aria-label={
          active ? t("看板 {{name}}", { name: active.name }) : t("标签筛选")
        }
      >
        <div className="tag-board-heading">
          {active && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("返回全部看板")}
              onClick={reset}
            >
              <ArrowLeft />
            </Button>
          )}
          <h2
            className="min-w-0 truncate text-base font-medium"
            title={active?.name}
          >
            {active?.name ?? t("标签筛选")}
          </h2>
          {active && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setEditor({ ...active, tags, match })}
              >
                <Pencil />
                {changed ? t("保存更改") : t("编辑看板")}
              </Button>
              <Button
                variant="destructive-ghost"
                size="icon-sm"
                aria-label={t("删除当前看板")}
                onClick={() => setRemoving(active)}
              >
                <Trash2 />
              </Button>
            </>
          )}
        </div>
        <div className="tag-board-filters">
          {tagSelect(tags, setTags)}
          {matchSelect(match, setMatch)}
          <Button
            variant="outline"
            size="sm"
            disabled={!tags.length || loading || !!error}
            onClick={() => setEditor({ name: "", tags, match })}
          >
            <Save />
            {t("保存为看板")}
          </Button>
          {(tags.length > 0 || active) && (
            <Button
              variant="destructive-ghost"
              size="icon-sm"
              aria-label={t("清除筛选")}
              title={t("清除筛选")}
              onClick={reset}
            >
              <Trash2 />
            </Button>
          )}
          <span className="text-xs text-muted-foreground" role="status">
            {t("{{count}} 份文档", { count: filtered.length })}
          </span>
          <div className="ml-auto flex gap-1">
            <Button
              variant={view === "grid" ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={t("网格视图")}
              onClick={() => setView("grid")}
            >
              <LayoutGrid />
            </Button>
            <Button
              variant={view === "list" ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={t("列表视图")}
              onClick={() => setView("list")}
            >
              <List />
            </Button>
          </div>
        </div>
        {!!tags.length && (
          <div className="document-badges my-3">
            {tags.map((tag) => (
              <Badge key={tag} variant="secondary">
                {legacy.get(tag) ??
                  options.find((t) => tagKey(t) === tag) ??
                  tag}
              </Badge>
            ))}
          </div>
        )}
        {!tags.length ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {t("选择标签查看匹配文档")}
          </p>
        ) : filtered.length ? (
          <LibraryDocuments
            key={JSON.stringify([activeId, tags, match, query])}
            documents={filtered}
            libraryView={view}
            jobs={jobs}
            processingError={processingError}
            openDocument={openDocument}
            favorite={favorite}
            onSettings={onSettings}
            onOverview={onOverview}
            onUsage={onUsage}
            activeId={detailId}
            onActivate={onDetail}
          />
        ) : (
          <p className="py-12 text-center text-sm text-muted-foreground">
            {t("没有符合当前标签组合的文档")}
          </p>
        )}
      </section>
      <Dialog
        open={!!editor}
        onOpenChange={(open) => {
          if (!open && !busy) setEditor(null);
        }}
      >
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>
              {editor?.id ? t("编辑标签看板") : t("保存标签看板")}
            </DialogTitle>
            <DialogDescription>
              {t("文档列表会按所选标签自动更新。")}
            </DialogDescription>
          </DialogHeader>
          {editor && (
            <fieldset disabled={busy} className="space-y-4 min-w-0">
              <div className="space-y-2">
                <label htmlFor="board-name" className="text-sm font-medium">
                  {t("看板名称")}
                </label>
                <Input
                  id="board-name"
                  autoFocus
                  value={editor.name}
                  maxLength={80}
                  placeholder={t("例如：Web 安全")}
                  onChange={(e) =>
                    setEditor({ ...editor, name: e.target.value })
                  }
                />
              </div>
              <div className="flex flex-wrap gap-2">
                {tagSelect(editor.tags, (tags) =>
                  setEditor({ ...editor, tags }),
                )}
                {matchSelect(editor.match, (match) =>
                  setEditor({ ...editor, match }),
                )}
              </div>
              <div className="document-badges">
                {editor.tags.map((tag) => (
                  <Badge key={tag} variant="secondary">
                    {tag}
                  </Badge>
                ))}
              </div>
              <p className="text-sm text-muted-foreground">
                {t("匹配 {{count}} 份文档", {
                  count: matchTagBoard(documents, editor, legacy).length,
                })}
              </p>
              <DialogFooter variant="action">
                <Button
                  disabled={
                    busy ||
                    !editor.name.trim() ||
                    !editor.tags.length ||
                    editor.tags.length > 30
                  }
                  onClick={() => void save()}
                >
                  {busy ? t("保存中…") : t("保存")}
                </Button>
              </DialogFooter>
            </fieldset>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open && !busy) setRemoving(null);
        }}
      >
        <AlertDialogContent showCloseButton={!busy}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("删除看板“{{name}}”？", { name: removing?.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("只删除这个标签组合，文档和标签都会保留。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="action">
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void remove()}
            >
              {busy ? t("删除中…") : t("删除看板")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
