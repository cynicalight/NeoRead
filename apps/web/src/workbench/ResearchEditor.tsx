import { t } from "../i18n";
import { useEffect, useMemo, useState, useRef } from "react";
import { api } from "@neoread/api";
import type {
  Document,
  ResearchMemory,
  ResearchProject,
  ResearchQuestion,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@neoread/ui/components/dialog";
import { Input } from "@neoread/ui/components/input";
import { Textarea } from "@neoread/ui/components/textarea";
import { toast } from "sonner";
import { useReaderStore } from "../store";
import { paperCategories } from "../papers/model";
import { WorkbenchSelect } from "./WorkbenchSelect";

export type Edit =
  | { mode: "project"; value: ResearchProject }
  | { mode: "question"; value: ResearchQuestion }
  | { mode: "memory"; value: ResearchMemory; includeDocument?: string }
  | { mode: "delete"; value: ResearchProject };
function AnnotationQuestions({
  ids,
  choose,
}: {
  ids: string[];
  choose: (text: string) => void;
}) {
  const [notes, setNotes] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const c = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => c.current?.abort(), []);
  async function load() {
    const controller = (c.current = new AbortController());
    setBusy(true);
    try {
      const found: string[] = [];
      for (const id of ids) {
        const annotations = await api.annotations(id, controller.signal);
        for (const a of annotations)
          if (
            a.kind === "question" &&
            !a.resolved &&
            !a.answerId &&
            a.note.trim()
          )
            found.push(a.note);
      }
      setNotes(found);
    } catch (e) {
      if (!controller.signal.aborted) toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return notes ? (
    <div className="grid max-h-36 gap-1 overflow-y-auto">
      {notes.length ? (
        notes.map((text, i) => (
          <Button
            key={i}
            variant="ghost"
            className="h-auto justify-start whitespace-normal text-left"
            onClick={() => choose(text)}
          >
            {text}
          </Button>
        ))
      ) : (
        <p className="text-xs text-muted-foreground">
          {t("项目资料中没有未解决的问题")}
        </p>
      )}
    </div>
  ) : (
    <Button
      variant="outline"
      size="sm"
      disabled={busy}
      onClick={() => void load()}
    >
      {t("从问题批注选择")}
    </Button>
  );
}

export function ResearchEditor({
  memories,
  scope,
  edit,
  existing,
  busy,
  documents,
  submit,
  remove,
  close,
}: {
  scope: string[];
  memories: ResearchMemory[];
  edit: Edit;
  existing: boolean;
  busy: boolean;
  documents: Document[];
  submit: (e: Edit) => void;
  remove?: () => void;
  close: () => void;
}) {
  const preferences = useReaderStore((s) => s.libraryPreferences.papers);
  const folders = useMemo(
    () =>
      edit.mode === "project"
        ? paperCategories(
            preferences || {},
            documents.filter((d) => d.library === "papers"),
          )
        : [],
    [edit.mode, preferences, documents],
  );
  const [item, set] = useState(edit);
  const [query, filter] = useState("");
  const [confirm, confirmRemoval] = useState(false);
  const chosen = item.mode === "project" ? item.value.documentIds : [];
  const matches: Document[] = [];
  if (item.mode === "project") {
    const term = query.trim().toLowerCase();
    for (const d of documents) {
      if (d.deletedAt || chosen.includes(d.id)) continue;
      if (
        term &&
        ![d.title, d.author, ...d.tags].join(" ").toLowerCase().includes(term)
      )
        continue;
      matches.push(d);
      if (matches.length === 40) break;
    }
  }
  const title =
    item.mode === "delete"
      ? t("删除研究项目")
      : item.mode === "project"
        ? item.value.id
          ? t("项目设置")
          : t("新建研究项目")
        : item.mode === "question"
          ? t("研究问题")
          : t("项目记忆");
  const disabled =
    item.mode === "project"
      ? !item.value.name.trim()
      : item.mode === "delete"
        ? false
        : !item.value.text.trim() ||
          (item.mode === "question" && item.value.text.length > 500);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {item.mode === "delete" ? (
          <p className="text-sm wrap-anywhere">
            {t("删除「{{name}}」及其研究问题和记忆？书库里的原文会保留。", {
              name: item.value.name,
            })}
          </p>
        ) : item.mode === "project" ? (
          <>
            <Input
              autoFocus
              placeholder={t("项目名称")}
              aria-label={t("项目名称")}
              maxLength={120}
              value={item.value.name}
              onChange={(e) =>
                set({ ...item, value: { ...item.value, name: e.target.value } })
              }
            />
            <Textarea
              placeholder={t("研究目标、比较条件或排除标准")}
              aria-label={t("研究目标")}
              value={item.value.criteria}
              onChange={(e) =>
                set({
                  ...item,
                  value: { ...item.value, criteria: e.target.value },
                })
              }
            />
            <div className="flex items-center justify-between gap-2 text-sm">
              {t("追踪新资料")}
              <WorkbenchSelect
                label={t("监听分类")}
                value={item.value.folder || ""}
                options={[
                  ["", t("不监听")],
                  ...folders.map((f) => [f, f] as const),
                  ...(item.value.folder && !folders.includes(item.value.folder)
                    ? [
                        [
                          item.value.folder,
                          item.value.folder + t("（分类不存在）"),
                        ] as const,
                      ]
                    : []),
                ]}
                onChange={(folder) =>
                  set({ ...item, value: { ...item.value, folder } })
                }
              />
            </div>
            {item.value.folder && (
              <p className="text-xs text-muted-foreground">
                {t(
                  "先检查分类内已有的论文，之后自动检查新增论文。确认后才会加入项目。",
                )}
              </p>
            )}
            <div className="text-sm">
              {t("项目资料")} · {chosen.length} / 32
            </div>
            <Input
              aria-label={t("搜索资料")}
              placeholder={t("搜索标题、作者或标签")}
              value={query}
              onChange={(e) => filter(e.target.value)}
            />
            <div className="max-h-56 overflow-y-auto">
              {[...chosen, ...matches.map((d) => d.id)].map((id) => (
                <label
                  key={id}
                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent"
                >
                  <Checkbox
                    checked={chosen.includes(id)}
                    disabled={chosen.length >= 32 && !chosen.includes(id)}
                    onCheckedChange={(add) =>
                      set({
                        ...item,
                        value: {
                          ...item.value,
                          documentIds: add
                            ? [...chosen, id]
                            : chosen.filter((k) => k !== id),
                        },
                      })
                    }
                  />
                  <span className="truncate">
                    {documents.find((d) => d.id === id)?.title ||
                      t("已移除的资料")}
                  </span>
                </label>
              ))}
            </div>
          </>
        ) : (
          <>
            {item.mode === "question" &&
              !existing &&
              !item.value.text &&
              !!scope.length && (
                <AnnotationQuestions
                  ids={scope}
                  choose={(text) =>
                    set({ ...item, value: { ...item.value, text } })
                  }
                />
              )}
            {item.mode === "memory" && item.includeDocument && (
              <p className="text-sm">
                {t("保存后将《{{title}}》加入项目。", {
                  title:
                    documents.find((d) => d.id === item.includeDocument)
                      ?.title ?? "",
                })}
              </p>
            )}
            {item.mode === "question" && (
              <Input
                aria-label={t("跟踪词")}
                placeholder={t("跟踪词，用逗号分隔，留空匹配问题原句")}
                maxLength={120}
                value={item.value.terms || ""}
                onChange={(e) =>
                  set({
                    ...item,
                    value: { ...item.value, terms: e.target.value },
                  })
                }
              />
            )}
            {item.mode === "memory" &&
              item.value.source &&
              !existing &&
              memories.length > 0 && (
                <WorkbenchSelect
                  label={t("保存方式")}
                  value={item.value.id}
                  options={[
                    [edit.value.id, t("存成新证据")],
                    ...memories.map(
                      (m) =>
                        [
                          m.id,
                          t("修订") + " · " + m.text.slice(0, 35),
                        ] as const,
                    ),
                  ]}
                  onChange={(id) =>
                    set({
                      ...item,
                      value: {
                        ...item.value,
                        id,
                        text: memories.find((m) => m.id === id)?.text || "",
                      },
                    })
                  }
                />
              )}
            {item.mode === "memory" &&
              memories.some((m) => m.id === item.value.id) && (
                <Input
                  aria-label={t("修订原因")}
                  placeholder={t("修订原因（选填）")}
                  value={item.value.reason || ""}
                  onChange={(e) =>
                    set({
                      ...item,
                      value: { ...item.value, reason: e.target.value },
                    })
                  }
                />
              )}
            {item.mode === "memory" &&
              (item.value.source ? (
                <blockquote className="max-h-44 overflow-y-auto border-l-2 pl-3 text-sm text-muted-foreground wrap-anywhere">
                  {item.value.source.text}
                </blockquote>
              ) : (
                <WorkbenchSelect
                  label={t("记忆类型")}
                  options={[
                    ["rule", t("研究约定")],
                    ["hypothesis", t("假设")],
                  ]}
                  value={item.value.kind}
                  onChange={(kind) =>
                    set({ ...item, value: { ...item.value, kind } })
                  }
                />
              ))}
            {item.mode === "question" && item.value.text.length > 500 && (
              <p role="alert">{t("请把问题精简到 500 字以内")}</p>
            )}
            <Textarea
              autoFocus
              aria-label={title}
              maxLength={item.mode === "question" ? 500 : 4000}
              placeholder={
                item.mode === "question"
                  ? t("想持续跟进什么问题？")
                  : t("写下自己的判断和适用条件")
              }
              value={item.value.text}
              onChange={(e) =>
                set(
                  item.mode === "question"
                    ? {
                        ...item,
                        value: { ...item.value, text: e.target.value },
                      }
                    : {
                        ...item,
                        value: { ...item.value, text: e.target.value },
                      },
                )
              }
            />
          </>
        )}
        <DialogFooter>
          {existing && (
            <Button
              className="mr-auto"
              variant="ghost"
              disabled={busy}
              onClick={() => (confirm ? remove?.() : confirmRemoval(true))}
            >
              {confirm ? t("确认删除") : t("删除")}
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={close}>
            {t("取消")}
          </Button>
          <Button
            disabled={busy || disabled}
            variant={item.mode === "delete" ? "destructive" : "default"}
            onClick={() => submit(item)}
          >
            {item.mode === "delete"
              ? t("确认删除")
              : item.mode === "memory" && item.value.id !== edit.value.id
                ? t("确认修订")
                : t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
