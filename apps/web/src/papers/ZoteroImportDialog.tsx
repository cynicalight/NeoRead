import { importWithPaperNotes } from "../paper-note-state";
import { EndNoteSourcePicker } from "./EndNoteSourcePicker";
import { confirmLargePaper } from "../LargePaperDialog";
import { useEffect, useRef, useState } from "react";
import { Download, FolderOpen, Loader2 } from "lucide-react";
import {
  api,
  RequestError,
  type ZoteroImportResult,
  type ZoteroScan,
} from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import { Input } from "@neoread/ui/components/input";
import { Progress } from "@neoread/ui/components/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { refreshLibrary } from "../store";
import { downloadText } from "../download";
import { t } from "../i18n";

type Outcome = ZoteroImportResult | { status: "failed"; error: string };
const statusLabels = {
  get imported() {
    return t("已导入");
  },
  get merged() {
    return t("已合并到现有文件");
  },
  get exists() {
    return t("已迁移，跳过");
  },
  get failed() {
    return t("导入失败");
  },
};

export function ZoteroImportDialog({
  open,
  onOpenChange,
  source = "zotero",
}: {
  source?: "zotero" | "endnote";
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const endnote = source === "endnote";
  const sourceName = endnote ? "EndNote" : "Zotero";
  const [directory, setDirectory] = useState("");
  const [linkedBase, setLinkedBase] = useState("");
  const [scan, setScan] = useState<ZoteroScan>();
  const [autoTranslate, setAutoTranslate] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [phase, setPhase] = useState<
    "source" | "scanning" | "preview" | "running" | "finished"
  >("source");
  const [error, setError] = useState("");
  const [current, setCurrent] = useState("");
  const [completed, setCompleted] = useState(0);
  const [total, setTotal] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [visibleCount, setVisibleCount] = useState(100);
  const [query, setQuery] = useState("");
  const stop = useRef(false);
  const busy = phase === "scanning" || phase === "running";
  useEffect(() => {
    let active = true;
    if (!endnote)
      void api.zoteroDefaults().then(
        ({ directory }) => {
          if (active) setDirectory((previous) => previous || directory);
        },
        () => {},
      );
    return () => {
      active = false;
      stop.current = true;
    };
  }, []);

  const chooseDirectory = async (linked: boolean) => {
    try {
      const path = await window.neoreadDesktop?.chooseZoteroDirectory?.();
      if (path) (linked ? setLinkedBase : setDirectory)(path);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const scanLibrary = async (path = directory) => {
    setDirectory(path);
    setError("");
    setPhase("scanning");
    try {
      const result = await (endnote
        ? api.scanEndNote(path.trim())
        : api.scanZotero(path.trim(), linkedBase.trim()));
      setScan(result);
      setAutoTranslate(false);
      setSelected(
        new Set(
          result.entries
            .filter((entry) => !entry.issue)
            .map((entry) => entry.id),
        ),
      );
      setOutcomes({});
      setVisibleCount(100);
      setPhase("preview");
    } catch (e) {
      setError((e as Error).message);
      setPhase("source");
    }
  };
  const startImport = async () => {
    if (!scan || selected.size === 0 || busy) return;
    const entries = scan.entries.filter(
      (entry) => selected.has(entry.id) && !entry.issue && !outcomes[entry.id],
    );
    if (!entries.length) return;
    stop.current = false;
    setStopping(false);
    setError("");
    setCompleted(0);
    setTotal(entries.length);
    setPhase("running");
    for (const entry of entries) {
      if (stop.current) break;
      setCurrent(entry.title);
      let result: Outcome;
      try {
        try {
          result = await importWithPaperNotes(() =>
            (endnote ? api.importEndNote : api.importZotero)(
              scan.id,
              entry.id,
              {
                autoTranslate,
              },
            ),
          );
        } catch (error) {
          if (!(error instanceof RequestError) || error.code !== "large-paper")
            throw error;
          const library = await confirmLargePaper();
          if (!library) {
            stop.current = true;
            break;
          }
          result = await importWithPaperNotes(() =>
            (endnote ? api.importEndNote : api.importZotero)(
              scan.id,
              entry.id,
              {
                library,
                allowLarge: true,
                autoTranslate,
              },
            ),
          );
        }
      } catch (e) {
        result = { status: "failed", error: (e as Error).message };
      }
      setOutcomes((previous) => ({ ...previous, [entry.id]: result }));
      setCompleted((count) => count + 1);
    }
    setCurrent("");
    try {
      await refreshLibrary();
    } catch {
      setError(t("导入结果已保存，但书库刷新失败，请重新打开书库。"));
    }
    setPhase("finished");
  };
  const exportReport = () => {
    if (!scan) return;
    downloadText(
      JSON.stringify(
        {
          source: scan.directory,
          exportedAt: new Date().toISOString(),
          warnings: scan.warnings,
          entries: scan.entries.map((entry) => ({
            ...entry,
            outcome: outcomes[entry.id] || {
              status: entry.issue ? "unavailable" : "notImported",
            },
          })),
        },
        null,
        2,
      ),
      `${source}-migration-report.json`,
      "application/json",
    );
  };
  const ready = scan?.entries.filter((entry) => !entry.issue) || [];
  const visible =
    scan?.entries.filter((entry) =>
      `${entry.title} ${entry.filename} ${entry.collections.join(" ")}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    ) || [];
  const counts = Object.values(outcomes).reduce(
    (counts, result) => {
      counts[result.status] += 1;
      return counts;
    },
    { imported: 0, merged: 0, exists: 0, failed: 0 },
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t("从 {{source}} 导入", { source: sourceName })}
          </DialogTitle>
          <DialogDescription>
            {endnote
              ? t(
                  "复制本机 PDF、论文信息、标签和笔记，将支持的 PDF 标记转换为 NeoRead 批注并清除副本中的对应标记。EndNote 源数据保持不变。",
                )
              : t(
                  "复制本机 PDF、论文信息、分类、标签、笔记和可转换的批注。Zotero 原数据保持不变。",
                )}
          </DialogDescription>
          {!endnote && (
            <p className="text-muted-foreground text-xs">
              {t(
                "导入相同 PDF 时，保留正文较长的笔记；长度相同则保留现有笔记。",
              )}
            </p>
          )}
        </DialogHeader>
        {!scan ? (
          endnote ? (
            <EndNoteSourcePicker
              busy={busy}
              onConfirm={(path) => void scanLibrary(path)}
            />
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void scanLibrary();
              }}
            >
              <div className="grid gap-2">
                <label
                  htmlFor="zotero-directory"
                  className="text-sm font-medium"
                >
                  {t("Zotero 资料目录")}
                </label>
                <div className="flex gap-2">
                  <Input
                    id="zotero-directory"
                    value={directory}
                    disabled={busy}
                    onChange={(event) => setDirectory(event.target.value)}
                    placeholder={t("包含 zotero.sqlite 和 storage 的目录")}
                  />
                  {window.neoreadDesktop?.chooseZoteroDirectory && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      aria-label={t("选择 Zotero 资料目录")}
                      onClick={() => void chooseDirectory(false)}
                    >
                      <FolderOpen />
                    </Button>
                  )}
                </div>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "可在 Zotero「设置 → 高级 → 资料目录」查看。先下载所需附件，再完全退出 Zotero 后扫描（macOS 按 ⌘Q，关闭窗口不等于退出）。",
                  )}
                </p>
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">
                  {t("使用链接附件")}
                </summary>
                <div className="mt-3 grid gap-2">
                  <label htmlFor="zotero-linked-base">
                    {t("链接附件基目录（可选）")}
                  </label>
                  <div className="flex gap-2">
                    <Input
                      id="zotero-linked-base"
                      value={linkedBase}
                      placeholder={t("留空自动识别，或手动指定目录")}
                      disabled={busy}
                      onChange={(event) => setLinkedBase(event.target.value)}
                    />
                    {window.neoreadDesktop?.chooseZoteroDirectory && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        aria-label={t("选择链接附件基目录")}
                        onClick={() => void chooseDirectory(true)}
                      >
                        <FolderOpen />
                      </Button>
                    )}
                  </div>
                </div>
              </details>
              <p className="text-muted-foreground text-xs">
                {t(
                  "富文本笔记转为纯文本。手绘、图片和无法定位的批注保留文本与原始位置；图片本身不迁移。仅有元数据、独立笔记和独立附件暂不导入。",
                )}
              </p>
              <Button type="submit" disabled={busy || !directory.trim()}>
                {busy && <Loader2 className="animate-spin" />}
                {busy ? t("扫描中") : t("扫描资料库")}
              </Button>
            </form>
          )
        ) : (
          <div className="grid min-w-0 gap-3">
            <p className="text-sm">
              {t(
                "共 {{total}} 条附件或论文记录，可导入 {{ready}} 条，需处理 {{rest}} 条。",
                {
                  total: scan.entries.length,
                  ready: ready.length,
                  rest: scan.entries.length - ready.length,
                },
              )}
            </p>
            {scan.warnings.map((warning) => (
              <p key={warning} className="text-muted-foreground text-xs">
                {warning}
              </p>
            ))}
            <p className="text-muted-foreground text-xs">
              {t(
                "同一论文的多个 PDF 分别导入。超过 100 页且大于 100 MB 时需确认是否是论文。",
              )}
            </p>
            <div className="grid gap-1.5">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={autoTranslate}
                  disabled={phase !== "preview"}
                  onCheckedChange={(checked) =>
                    setAutoTranslate(checked === true)
                  }
                  aria-describedby="batch-import-translation-help"
                />
                {t("自动翻译本次导入的所有论文")}
              </label>
              <p
                id="batch-import-translation-help"
                className="text-muted-foreground pl-6 text-xs"
              >
                {autoTranslate
                  ? t(
                      "新增论文解析后将全部排队翻译，不受全局页数上限限制，会消耗模型额度。",
                    )
                  : t("只导入并解析原文，需要时可手动翻译。")}
              </p>
            </div>
            {phase === "running" && (
              <div role="status" className="grid gap-2">
                <p className="truncate text-sm">
                  {t("{{current}}（{{completed}}/{{total}}）", {
                    current: stopping ? t("正在完成当前附件…") : current,
                    completed,
                    total,
                  })}
                </p>
                <Progress value={total ? (completed / total) * 100 : 0} />
              </div>
            )}
            {phase === "finished" && (
              <p role="status" className="text-sm">
                {t(
                  "新增 {{imported}}，合并 {{merged}}，已迁移 {{exists}}，失败 {{failed}}。",
                  counts,
                )}
                {stopping && t("已停止后续导入。")}
              </p>
            )}
            <div className="flex items-center gap-3">
              <Input
                className="rounded-full px-3"
                aria-label={t("筛选 {{source}} 记录", { source: sourceName })}
                placeholder={t("筛选标题或分类")}
                value={query}
                disabled={busy}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setVisibleCount(100);
                }}
              />
              {phase === "preview" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setSelected(
                      new Set(
                        selected.size === ready.length
                          ? []
                          : ready.map((entry) => entry.id),
                      ),
                    )
                  }
                >
                  {selected.size === ready.length
                    ? t("取消全选")
                    : t("全选可导入")}
                </Button>
              )}
            </div>
            <ul
              className="grid max-h-72 gap-1 overflow-y-auto rounded-md border p-2"
              aria-label={t("{{source}} 迁移记录", { source: sourceName })}
            >
              {visible.slice(0, visibleCount).map((entry) => {
                const result = outcomes[entry.id];
                const warnings =
                  result && result.status !== "failed"
                    ? result.warnings
                    : entry.warnings;
                return (
                  <li key={entry.id} className="flex min-w-0 gap-3 rounded p-2">
                    <Checkbox
                      aria-label={t("导入 {{title}}（{{file}}）", {
                        title: entry.title,
                        file: entry.filename || entry.id,
                      })}
                      disabled={phase !== "preview" || !!entry.issue}
                      checked={selected.has(entry.id)}
                      onCheckedChange={(checked) =>
                        setSelected((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(entry.id);
                          else next.delete(entry.id);
                          return next;
                        })
                      }
                    />
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="truncate font-medium" title={entry.title}>
                        {entry.title}
                      </p>
                      <p
                        className="text-muted-foreground truncate text-xs"
                        title={entry.filename}
                      >
                        {entry.filename || t("无 PDF")}
                        {entry.collections.length > 0 &&
                          ` · ${entry.collections.join(t("、"))}`}
                      </p>
                      <p className="text-muted-foreground text-xs">
                        {result
                          ? statusLabels[result.status]
                          : entry.issue ||
                            (endnote
                              ? t("{{notes}} 条笔记 · 导入时识别 PDF 批注", {
                                  notes: entry.notes,
                                })
                              : t("{{notes}} 条笔记 · {{annotations}} 条批注", {
                                  notes: entry.notes,
                                  annotations: entry.annotations,
                                }))}
                      </p>
                      {result?.status === "failed" && (
                        <p className="text-destructive text-xs">
                          {result.error}
                        </p>
                      )}
                      {warnings.length > 0 && (
                        <details className="mt-1 text-xs text-muted-foreground">
                          <summary className="cursor-pointer">
                            {t("{{count}} 项说明", { count: warnings.length })}
                          </summary>
                          <ul className="mt-1 grid gap-1">
                            {warnings.map((warning, index) => (
                              <li key={index}>{warning}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  </li>
                );
              })}
              {!visible.length && (
                <li className="p-3 text-sm text-muted-foreground">
                  {t("没有符合条件的记录。")}
                </li>
              )}
              {visible.length > visibleCount && (
                <li>
                  <Button
                    variant="ghost"
                    className="w-full"
                    onClick={() => setVisibleCount((value) => value + 100)}
                  >
                    {t("显示更多（剩余 {{count}}）", {
                      count: visible.length - visibleCount,
                    })}
                  </Button>
                </li>
              )}
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              {phase !== "running" && (
                <Button variant="outline" onClick={exportReport}>
                  <Download />
                  {t("导出报告")}
                </Button>
              )}
              {phase === "running" ? (
                <Button
                  variant="outline"
                  disabled={stopping}
                  onClick={() => {
                    stop.current = true;
                    setStopping(true);
                  }}
                >
                  {t("停止后续导入")}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  onClick={() => {
                    setScan(undefined);
                    setPhase("source");
                    setError("");
                    setQuery("");
                  }}
                >
                  {t("重新扫描")}
                </Button>
              )}
              {phase === "preview" && (
                <Button
                  disabled={selected.size === 0}
                  onClick={() => void startImport()}
                >
                  {t("导入选中 {{count}} 条", { count: selected.size })}
                </Button>
              )}
              {phase === "finished" && (
                <Button onClick={() => onOpenChange(false)}>{t("完成")}</Button>
              )}
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
