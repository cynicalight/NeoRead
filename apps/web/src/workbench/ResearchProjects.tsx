import { useEffect, useState, useRef } from "react";
import {
  BookOpen,
  ChevronRight,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { api } from "@neoread/api";
import type {
  Document,
  ResearchCatalog,
  ResearchHit,
  ResearchMemory,
  ResearchProject,
  ResearchQuestion,
  ResearchResults,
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
import { openLinkTarget, useReaderStore } from "../store";
import { createResearchWatch } from "./research-watch";
import { webSearchEnabled } from "../chat/web-search";
import type { WorkbenchAutomationInput } from "@neoread/core";
import { paperCategories } from "../papers/model";
import type { ResearchDiscovery } from "@neoread/core";
import { WorkbenchSelect } from "./WorkbenchSelect";
import type { WorkbenchDraft } from "./WorkbenchComposer";

const labels = { rule: "研究约定", hypothesis: "假设", finding: "已核对" };
function available(
  p: ResearchProject,
  docs: Document[],
  revisions: Record<string, string>,
  hit: ResearchHit,
) {
  return (
    p.documentIds.includes(hit.documentId) &&
    revisions[hit.documentId] === hit.revision &&
    docs.some((d) => d.id === hit.documentId && !d.deletedAt)
  );
}
export function researchDraft(
  p: ResearchProject,
  docs: Document[],
  revisions: Record<string, string>,
  question: string,
): WorkbenchDraft {
  const sources = docs.filter(
    (d) => !d.deletedAt && p.documentIds.includes(d.id),
  );
  if (!sources.length || sources.length !== p.documentIds.length)
    throw Error("请先检查项目资料，移除已不可用的文档");
  const context = p.memories.flatMap((m) => {
    const h = m.source;
    if (h && !available(p, docs, revisions, h)) return [];
    const title = h && sources.find((d) => d.id === h.documentId)?.title;
    return [
      `- ${labels[m.kind]} · ${m.text}${h ? `（《${title}》${h.label}）` : ""}`,
    ];
  });
  return {
    libraries: [...new Set(sources.map((d) => d.library))],
    documentIds: p.documentIds,
    prompt: [
      question,
      `研究项目 · ${p.name}`,
      p.criteria,
      ...context,
      "请只依据所选资料作答，引用原文并标明出处。区分已有判断、假设和新证据。",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
type Edit =
  | { mode: "project"; value: ResearchProject }
  | { mode: "question"; value: ResearchQuestion }
  | { mode: "memory"; value: ResearchMemory; includeDocument?: string }
  | { mode: "delete"; value: ResearchProject };
const empty: ResearchProject = {
  id: "",
  name: "",
  criteria: "",
  documentIds: [],
  memories: [],
  questions: [],
  version: 0,
};
function upsert<T extends { id: string }>(list: T[], item: T) {
  return list.some((i) => i.id === item.id)
    ? list.map((i) => (i.id === item.id ? item : i))
    : [...list, item];
}

export function useResearchInbox(active: boolean) {
  const [items, replace] = useState<ResearchDiscovery[]>([]);
  const [failed, setFailed] = useState(false);
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    if (!active) return;
    const c = new AbortController();
    const read = async () => {
      try {
        const data = await api.researchDiscoveries(c.signal);
        if (!c.signal.aborted) {
          replace(data);
          setFailed(false);
        }
      } catch {
        if (!c.signal.aborted) setFailed(true);
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), 30000);
    return () => {
      c.abort();
      window.clearInterval(timer);
    };
  }, [active, epoch]);
  return { items, failed, refresh: () => setEpoch((n) => n + 1) };
}
type Inbox = ReturnType<typeof useResearchInbox>;

type StartWatch = (input: WorkbenchAutomationInput) => void;
export function ResearchProjects({
  initialId,
  fromChat,
  onWatch,
  inbox,
  documents,
  onAsk,
}: {
  initialId?: string;
  fromChat?: string;
  inbox: Inbox;
  onWatch: StartWatch;
  documents: Document[];
  onAsk: (
    p: ResearchProject,
    draft: WorkbenchDraft,
    revisions: Record<string, string>,
  ) => void;
}) {
  const [data, setData] = useState<ResearchCatalog>();
  const [selected, select] = useState(initialId ?? "");
  const [question, setQuestion] = useState(fromChat);
  const [error, setError] = useState("");
  const [reload, refresh] = useState(0);
  const [edit, setEdit] = useState<Edit>();
  const [busy, setBusy] = useState(false);
  const p =
    data?.projects.find((item) => item.id === selected) ?? data?.projects[0];
  useEffect(() => {
    const c = new AbortController();
    api
      .researchProjects(c.signal)
      .then((value) => {
        if (!c.signal.aborted) {
          setData(value);
          setError("");
        }
      })
      .catch((e: Error) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [reload]);
  async function save(next: ResearchProject, remove = false) {
    setBusy(true);
    try {
      if (remove) {
        await api.deleteResearch(next);
        select("");
      } else {
        const saved = await api.saveResearch(next);
        select(saved.id);
        setData(
          (old) => old && { ...old, projects: upsert(old.projects, saved) },
        );
      }
      if (edit?.mode === "question") setQuestion(undefined);
      setEdit(undefined);
      inbox.refresh();
      refresh((i) => i + 1);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="workbench-island" aria-label="研究项目">
      <header className="workbench-header border-b">
        <h2 className="shrink-0 text-sm font-medium">研究项目</h2>
        <div className="flex min-w-0 items-center gap-2">
          {data && p && (
            <WorkbenchSelect
              label="切换项目"
              size="sm"
              value={p.id}
              options={data.projects.map(
                (item) => [item.id, item.name] as const,
              )}
              onChange={select}
              disabled={busy}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              inbox.refresh();
              refresh((i) => i + 1);
            }}
          >
            刷新
          </Button>
          <Button
            size="sm"
            disabled={!data || busy}
            onClick={() => setEdit({ mode: "project", value: empty })}
          >
            <Plus />
            新建项目
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-6 py-7 text-sm">
          {question && p && (
            <section className="rounded-lg bg-muted/60 p-3">
              <p className="line-clamp-3 wrap-anywhere">{question}</p>
              <div className="mt-2 flex justify-end gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setQuestion(undefined)}
                >
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setEdit({
                      mode: "question",
                      value: {
                        id: crypto.randomUUID(),
                        text: question,
                        paused: false,
                      },
                    })
                  }
                >
                  添加到当前项目
                </Button>
              </div>
            </section>
          )}
          {error ? (
            <p role="alert">{error}</p>
          ) : !data ? (
            <p role="status">正在读取项目…</p>
          ) : !p ? (
            <div className="grid justify-items-center gap-3 py-24 text-center">
              <BookOpen className="size-7 text-muted-foreground" />
              <h3 className="font-medium">想持续研究什么问题？</h3>
              <p className="text-muted-foreground">
                新建项目，选好要读的文章，再记录问题和证据。
              </p>
            </div>
          ) : (
            <Project
              key={p.id}
              {...{
                p,
                documents,
                edit: setEdit,
                save,
                busy,
                onAsk,
                inbox,
                onWatch,
              }}
              modelReady={!!data.modelReady}
              onInstalled={() => refresh((i) => i + 1)}
              revisions={data.revisions}
            />
          )}
        </div>
      </div>
      {edit && (
        <Editor
          {...{ edit, documents, busy }}
          scope={p?.documentIds ?? []}
          memories={p?.memories ?? []}
          close={() => setEdit(undefined)}
          submit={(item) => {
            if (item.mode === "project" || item.mode === "delete")
              void save(item.value, item.mode === "delete");
            else if (p)
              void save(
                item.mode === "question"
                  ? { ...p, questions: upsert(p.questions, item.value) }
                  : {
                      ...p,
                      documentIds: item.includeDocument
                        ? [...p.documentIds, item.includeDocument]
                        : p.documentIds,
                      memories: upsert(p.memories, item.value),
                    },
              );
          }}
          remove={
            p
              ? () => {
                  if (edit.mode === "memory")
                    void save({
                      ...p,
                      memories: p.memories.filter(
                        (m) => m.id !== edit.value.id,
                      ),
                    });
                  if (edit.mode === "question")
                    void save({
                      ...p,
                      questions: p.questions.filter(
                        (q) => q.id !== edit.value.id,
                      ),
                    });
                }
              : undefined
          }
          existing={
            !!p &&
            [...p.questions, ...p.memories].some((i) => i.id === edit.value.id)
          }
        />
      )}
    </section>
  );
}

function Project({
  onWatch,
  inbox,
  p,
  documents,
  revisions,
  modelReady,
  onInstalled,
  edit,
  save,
  busy,
  onAsk,
}: {
  p: ResearchProject;
  onWatch: StartWatch;
  inbox: Inbox;
  documents: Document[];
  revisions: Record<string, string>;
  modelReady: boolean;
  onInstalled: () => void;
  edit: (e: Edit) => void;
  save: (p: ResearchProject) => Promise<void>;
  busy: boolean;
  onAsk: (
    p: ResearchProject,
    draft: WorkbenchDraft,
    revisions: Record<string, string>,
  ) => void;
}) {
  const [watch, setWatch] = useState<string>();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ResearchResults>();
  const [searching, setSearching] = useState(false);
  const abort = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    setResults(undefined);
    setSearching(false);
    return () => abort.current?.abort();
  }, [p.version]);
  const title = (id: string) =>
    documents.find((d) => d.id === id && !d.deletedAt)?.title;
  const configure = () => edit({ mode: "project", value: p });
  async function search(text: string) {
    abort.current?.abort();
    const c = (abort.current = new AbortController());
    setQuery(text);
    setResults(undefined);
    setSearching(true);
    try {
      const value = await api.searchResearch(p, text, c.signal);
      if (!c.signal.aborted) setResults(value);
    } catch (e) {
      if (!c.signal.aborted) toast.error((e as Error).message);
    } finally {
      if (!c.signal.aborted) setSearching(false);
    }
  }
  function ask(question: string) {
    try {
      onAsk(p, researchDraft(p, documents, revisions, question), revisions);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  function link(h: ResearchHit) {
    const ok = available(p, documents, revisions, h);
    return (
      <Button
        variant="link"
        size="xs"
        className="max-w-full px-0"
        disabled={!ok}
        onClick={() =>
          void openLinkTarget({ id: h.documentId, location: h.location })
            .then((open) => {
              if (!open) toast.error("原文已不可用");
            })
            .catch((e) => toast.error(e.message))
        }
      >
        <BookOpen />
        <span className="truncate">
          {title(h.documentId) || "资料不可用"} · {h.label || "原文"}
        </span>
        {ok ? <ChevronRight /> : "待复核"}
      </Button>
    );
  }
  return (
    <>
      <div>
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-xl font-semibold">
            {p.name}
          </h2>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={configure}
          >
            管理资料 · {p.documentIds.length}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="删除项目"
            disabled={busy}
            onClick={() => edit({ mode: "delete", value: p })}
          >
            <Trash2 />
          </Button>
        </div>
        {p.criteria && (
          <p className="mt-2 whitespace-pre-wrap text-muted-foreground wrap-anywhere">
            {p.criteria}
          </p>
        )}
        {p.documentIds.some((id) => !title(id)) && (
          <p role="alert" className="mt-2 text-destructive">
            部分资料已移除，请在管理资料中更新范围
          </p>
        )}
      </div>
      <section>
        <div className="flex items-center justify-between">
          <h3 className="font-medium">关注的问题</h3>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              edit({
                mode: "question",
                value: { id: crypto.randomUUID(), text: "", paused: false },
              })
            }
          >
            <Plus />
            添加问题
          </Button>
        </div>
        {p.questions.length === 0 && (
          <p className="text-muted-foreground">
            写下要验证的判断，或从阅读批注中选择问题。
          </p>
        )}
        {p.folder && (
          <p className="mb-1 text-xs text-muted-foreground">
            监听「{p.folder}」及其子分类 · 只检查本地原文
          </p>
        )}
        {inbox.failed && p.folder && (
          <p role="alert">读取待核对证据失败，请刷新</p>
        )}
        {p.questions.map((q) => (
          <div
            key={q.id}
            className="flex flex-wrap items-center gap-1 border-b py-2 last:border-b-0"
          >
            <button
              className="min-w-40 flex-1 text-left wrap-anywhere hover:underline"
              disabled={busy}
              onClick={() => edit({ mode: "question", value: q })}
            >
              {q.paused && "已暂停 · "}
              {q.text}
            </button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={q.paused ? "继续关注" : "暂停关注"}
              onClick={() =>
                void save({
                  ...p,
                  questions: upsert(p.questions, { ...q, paused: !q.paused }),
                })
              }
            >
              {q.paused ? <Play /> : <Pause />}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!p.documentIds.length}
              onClick={() =>
                void search((q.terms || q.text).replace(/[,，]/g, " "))
              }
            >
              查原文
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!p.documentIds.length || busy}
              onClick={() => ask(q.text)}
            >
              新会话提问
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy || q.paused}
              onClick={() => setWatch(q.terms ?? "")}
            >
              追踪新文献
            </Button>
            {p.folder && !q.paused && (
              <div className="w-full text-xs text-muted-foreground">
                跟踪词 · {q.terms || q.text}
              </div>
            )}
            {p.folder &&
              !q.paused &&
              inbox.items
                .filter(
                  (x) =>
                    x.projectId === p.id &&
                    x.questionId === q.id &&
                    !p.documentIds.includes(x.hit.documentId),
                )
                .map(({ id, checkedAt, hit }) => (
                  <article
                    key={id}
                    className="my-1 grid w-full min-w-0 gap-1 rounded-lg bg-muted/60 p-3"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span>
                        待核对 · {new Date(checkedAt).toLocaleDateString()}
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void api
                            .dismissDiscovery(id)
                            .then(inbox.refresh)
                            .catch((e) => toast.error(e.message))
                        }
                      >
                        忽略
                      </Button>
                    </div>
                    <p className="max-h-32 overflow-auto whitespace-pre-wrap text-sm wrap-anywhere">
                      {hit.text}
                    </p>
                    <div className="flex items-center justify-between gap-2">
                      <Button
                        className="min-w-0 px-0"
                        variant="link"
                        size="xs"
                        onClick={() =>
                          void openLinkTarget({
                            id: hit.documentId,
                            location: hit.location,
                          }).catch((e) => toast.error(e.message))
                        }
                      >
                        <BookOpen />
                        <span className="truncate">
                          {title(hit.documentId) || "查看原文"} · {hit.label}
                        </span>
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || p.documentIds.length >= 32}
                        onClick={() =>
                          edit({
                            mode: "memory",
                            includeDocument: hit.documentId,
                            value: {
                              id: crypto.randomUUID(),
                              text: "",
                              kind: "finding",
                              source: hit,
                            },
                          })
                        }
                      >
                        加入并记录
                      </Button>
                    </div>
                  </article>
                ))}
          </div>
        ))}
      </section>
      {watch !== undefined && (
        <WatchDialog
          {...{ p, documents, onWatch, watch }}
          close={() => setWatch(undefined)}
        />
      )}
      <section>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) void search(query);
          }}
        >
          <Input
            aria-label="检索项目原文"
            placeholder="在项目资料中查找原文"
            value={query}
            maxLength={500}
            onChange={(e) => {
              abort.current?.abort();
              setSearching(false);
              setQuery(e.target.value);
              setResults(undefined);
            }}
          />
          <Button
            size="sm"
            type="submit"
            disabled={!p.documentIds.length || !query.trim() || searching}
          >
            <Search />
            {searching ? "检索中" : "检索"}
          </Button>
        </form>
        <SemanticSearch
          {...{ modelReady, onInstalled, p, save }}
          busy={busy || searching}
        />
        {results && (
          <div className="mt-3 space-y-3" aria-live="polite">
            <p className="text-xs text-muted-foreground">
              {results.hits.length
                ? `找到 ${results.hits.length} 段原文`
                : "未找到相关段落"}
              {results.semantic === "ready" && " · 已合并关键词和语义结果"}
              {results.semantic === "unavailable" &&
                " · 本地模型忙或不可用，当前仅显示关键词结果"}
              {results.semantic === "partial" &&
                " · 正在分批建索引，可再次检索以补充更多段落"}
              {results.waiting > 0 && ` · ${results.waiting} 份资料暂不可检索`}
            </p>
            {results.hits.map((h) => (
              <article
                key={h.documentId + h.blockId}
                className="border-l-2 pl-3"
              >
                <p className="max-h-40 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
                  {h.text}
                </p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <div className="min-w-0">{link(h)}</div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      edit({
                        mode: "memory",
                        value: {
                          id: crypto.randomUUID(),
                          kind: "finding",
                          text: "",
                          source: h,
                        },
                      })
                    }
                  >
                    记录证据
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
      <section>
        <div className="flex items-center justify-between">
          <h3 className="font-medium">项目记忆</h3>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              edit({
                mode: "memory",
                value: { id: crypto.randomUUID(), kind: "rule", text: "" },
              })
            }
          >
            <Plus />
            添加记忆
          </Button>
        </div>
        {!p.memories.length && (
          <p className="text-muted-foreground">
            可以记录研究约定、假设，或从原文保存证据。
          </p>
        )}
        {p.memories.map((m) => (
          <article key={m.id} className="border-b py-3 last:border-b-0">
            <div className="flex items-start gap-3">
              <span className="shrink-0 rounded bg-muted px-1.5 py-1 text-xs">
                {labels[m.kind]}
              </span>
              <p className="flex-1 whitespace-pre-wrap wrap-anywhere">
                {m.text}
              </p>
              <Button
                variant="ghost"
                size="xs"
                disabled={
                  busy ||
                  !p.documentIds.length ||
                  (!!m.source && !available(p, documents, revisions, m.source))
                }
                onClick={() =>
                  ask(
                    `请核对这个判断是否仍然成立，找出支持和反驳它的原文。逐条对照实验条件、样本和指标，指出哪些差异使证据不可比。证据不足时请说明缺口。最后给出一条可供我确认的修订建议，不要修改任何数据。\n待核对的判断 · ${m.text}`,
                  )
                }
              >
                查找反例
              </Button>
              <Button
                aria-label="编辑记忆"
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                onClick={() => edit({ mode: "memory", value: m })}
              >
                <Pencil />
              </Button>
            </div>
            {!!m.history?.length && (
              <details className="mt-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  修订记录 · {m.history.length}
                </summary>
                {m.history
                  .slice()
                  .reverse()
                  .map((v, i) => (
                    <div key={i} className="mt-2 border-l pl-3 wrap-anywhere">
                      <p>
                        {new Date(v.replacedAt).toLocaleString()} ·{" "}
                        {labels[v.kind]}
                      </p>
                      <p className="my-1">{v.text}</p>
                      {v.source && (
                        <>
                          <blockquote>{v.source.text}</blockquote>
                          {link(v.source)}
                        </>
                      )}
                      {v.reason && <p>修订原因 · {v.reason}</p>}
                    </div>
                  ))}
              </details>
            )}
            {m.source && (
              <details className="mt-1 text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  查看摘录
                  {!available(p, documents, revisions, m.source) &&
                    " · 待复核，提问时不引用"}
                </summary>
                <blockquote className="mt-2 whitespace-pre-wrap wrap-anywhere">
                  {m.source.text}
                </blockquote>
                {link(m.source)}
              </details>
            )}
          </article>
        ))}
      </section>
    </>
  );
}

function WatchDialog({
  watch,
  close,
  onWatch,
  p,
  documents,
}: {
  watch: string;
  close: () => void;
  onWatch: StartWatch;
  p: ResearchProject;
  documents: Document[];
}) {
  const [keywords, setKeywords] = useState(watch);
  const config = useReaderStore((s) => s.aiConfig);
  const enabled = webSearchEnabled(config?.primary ?? "", config?.webSearch);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>每周追踪新文献</DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          aria-label="公开检索词"
          placeholder="填写可公开的检索词"
          value={keywords}
          maxLength={250}
          onChange={(e) => setKeywords(e.target.value)}
        />
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>
            只把检索词写入任务指令。任务运行时会使用配置的模型和联网搜索，可能产生费用。
          </p>
          <p>
            任务可访问当前选中的 {p.documentIds.length}{" "}
            份资料。保存后独立运行，暂停问题或删除项目不会取消任务，请在「自动化任务」中单独管理。
          </p>
          {!enabled && <p role="status">请先在设置里配置模型和联网搜索。</p>}
          {!p.documentIds.length && (
            <p role="status">请先选择项目资料，避免访问整个书库。</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            取消
          </Button>
          <Button
            disabled={!enabled || !keywords.trim() || !p.documentIds.length}
            onClick={() => {
              try {
                onWatch(createResearchWatch(p, documents, keywords, config));
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            检查任务草稿
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SemanticSearch({
  p,
  save,
  busy,
  modelReady,
  onInstalled,
}: {
  p: ResearchProject;
  save: (p: ResearchProject) => Promise<void>;
  busy: boolean;
  modelReady: boolean;
  onInstalled: () => void;
}) {
  const [download, setDownload] = useState<AbortController>();
  useEffect(() => () => download?.abort(), [download]);
  async function install() {
    const c = new AbortController();
    setDownload(c);
    try {
      await api.installResearchModel(c.signal);
      if (!c.signal.aborted) onInstalled();
    } catch (e) {
      if (!c.signal.aborted) toast.error((e as Error).message);
    } finally {
      setDownload(undefined);
    }
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <label className="flex items-center gap-2">
        <Checkbox
          checked={!!p.semantic}
          disabled={busy || (!modelReady && !p.semantic)}
          onCheckedChange={(semantic) => void save({ ...p, semantic })}
        />
        本地语义检索
      </label>
      {!modelReady && (
        <Button
          size="xs"
          variant="link"
          disabled={busy}
          onClick={() => (download ? download.abort() : void install())}
        >
          {download ? "正在下载 · 取消" : "下载多语种模型（135 MB）"}
        </Button>
      )}
      {p.semantic && <span>仅在本机处理，首次检索会分批建立索引</span>}
    </div>
  );
}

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
          项目资料中没有未解决的问题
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
      从问题批注选择
    </Button>
  );
}

function Editor({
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
  const folders = paperCategories(
    preferences || {},
    documents.filter((d) => d.library === "papers"),
  );
  const [item, set] = useState(edit);
  const [query, filter] = useState("");
  const [confirm, confirmRemoval] = useState(false);
  const chosen = item.mode === "project" ? item.value.documentIds : [];
  const matches = documents
    .filter(
      (d) =>
        !d.deletedAt &&
        !chosen.includes(d.id) &&
        [d.title, d.author, ...d.tags]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .slice(0, 40);
  const title =
    item.mode === "delete"
      ? "删除研究项目"
      : item.mode === "project"
        ? item.value.id
          ? "项目设置"
          : "新建研究项目"
        : item.mode === "question"
          ? "研究问题"
          : "项目记忆";
  const disabled =
    item.mode === "project"
      ? !item.value.name.trim()
      : item.mode === "delete"
        ? false
        : !item.value.text.trim();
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
            删除「{item.value.name}」及其研究问题和记忆？书库里的原文会保留。
          </p>
        ) : item.mode === "project" ? (
          <>
            <Input
              autoFocus
              placeholder="项目名称"
              aria-label="项目名称"
              maxLength={120}
              value={item.value.name}
              onChange={(e) =>
                set({ ...item, value: { ...item.value, name: e.target.value } })
              }
            />
            <Textarea
              placeholder="研究目标、比较条件或排除标准"
              aria-label="研究目标"
              value={item.value.criteria}
              onChange={(e) =>
                set({
                  ...item,
                  value: { ...item.value, criteria: e.target.value },
                })
              }
            />
            <div className="flex items-center justify-between gap-2 text-sm">
              追踪新资料
              <WorkbenchSelect
                label="监听分类"
                value={item.value.folder || ""}
                options={[
                  ["", "不监听"],
                  ...folders.map((f) => [f, f] as const),
                  ...(item.value.folder && !folders.includes(item.value.folder)
                    ? [
                        [
                          item.value.folder,
                          item.value.folder + "（分类不存在）",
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
                先检查分类内已有的论文，之后自动检查新增论文。确认后才会加入项目。
              </p>
            )}
            <div className="text-sm">项目资料 · {chosen.length} / 32</div>
            <Input
              aria-label="搜索资料"
              placeholder="搜索标题、作者或标签"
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
                      "已移除的资料"}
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
                保存后将《
                {documents.find((d) => d.id === item.includeDocument)?.title}
                》加入项目。
              </p>
            )}
            {item.mode === "question" && (
              <Input
                aria-label="跟踪词"
                placeholder="跟踪词，用逗号分隔，留空匹配问题原句"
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
                  label="保存方式"
                  value={item.value.id}
                  options={[
                    [edit.value.id, "存成新证据"],
                    ...memories.map(
                      (m) => [m.id, "修订 · " + m.text.slice(0, 35)] as const,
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
                  aria-label="修订原因"
                  placeholder="修订原因（选填）"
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
                  label="记忆类型"
                  options={[
                    ["rule", "研究约定"],
                    ["hypothesis", "假设"],
                  ]}
                  value={item.value.kind}
                  onChange={(kind) =>
                    set({ ...item, value: { ...item.value, kind } })
                  }
                />
              ))}
            <Textarea
              autoFocus
              aria-label={title}
              maxLength={item.mode === "question" ? 500 : 4000}
              placeholder={
                item.mode === "question"
                  ? "想持续跟进什么问题？"
                  : "写下自己的判断和适用条件"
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
              {confirm ? "确认删除" : "删除"}
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            disabled={busy || disabled}
            variant={item.mode === "delete" ? "destructive" : "default"}
            onClick={() => submit(item)}
          >
            {item.mode === "delete"
              ? "确认删除"
              : item.mode === "memory" && item.value.id !== edit.value.id
                ? "确认修订"
                : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
