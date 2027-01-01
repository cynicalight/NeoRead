import { useEffect, useRef, useState } from "react";
import {
  api,
  type InstalledSkill,
  type McpChange,
  type McpSettings,
} from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { Switch } from "@neoread/ui/components/switch";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@neoread/ui/components/tabs";
import {
  Box,
  ChevronDown,
  ChevronRight,
  FileText,
  Link2,
  MessageCircle,
  Plug,
  RefreshCw,
  X,
} from "lucide-react";
import { CreateSkillDialog } from "../chat/CreateSkillDialog";
import { SearchInput } from "../SearchInput";
import { t } from "../i18n";
import { WorkbenchMarkdownPreview } from "./WorkbenchArtifacts";
import { McpEditor } from "./McpEditor";
import { InstallSkillDialog } from "./InstallSkillDialog";

const toggleStyle =
  "scale-110 data-unchecked:bg-foreground/25 dark:data-unchecked:bg-foreground/30";

function sourceName(source: string) {
  switch (source) {
    case "agents":
      return t("通用");
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "pi":
      return "Pi";
    default:
      return source;
  }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : t("无法加载设置");
}

function useCatalog<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setValue(result);
      },
      (failure: unknown) => {
        if (!controller.signal.aborted) setError(message(failure));
      },
    );
    return () => controller.abort();
  }, [load, revision]);
  function reload() {
    setValue(undefined);
    setError("");
    setRevision((n) => n + 1);
  }
  return { value, setValue, error, setError, reload };
}

type Server = McpSettings["servers"][number];
function status(server: Server) {
  switch (server.state) {
    case "disabled":
      return t("已禁用");
    case "connected":
      return t("已连接 · {{count}} 个工具", { count: server.tools });
    case "needs-auth":
      return t("需要认证");
    case "failed":
      return t("连接失败");
    case "disconnected":
      return t("未连接");
  }
}

export function WorkbenchPlugins({ onTry }: { onTry: (name: string) => void }) {
  const skills = useCatalog(api.installedSkills);
  const mcp = useCatalog(api.mcpSettings);
  const [tab, setTab] = useState("skills");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<"create" | "install">();
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<string>();
  const [preview, setPreview] = useState(false);
  const [editor, setEditor] = useState<{ server?: Server; enable?: boolean }>();
  const add = useRef<HTMLButtonElement>(null);
  const isSkill = tab === "skills";
  const selected = skills.value?.find((item) => item.name === detail);
  const catalog = isSkill ? skills : mcp;
  const entries = isSkill ? skills.value : mcp.value?.servers;
  const term = query.trim().toLowerCase();
  const rows = term
    ? entries?.filter((item) =>
        `${item.name} ${"source" in item ? `${item.source} ${item.description}` : `${item.target ?? ""} ${item.http ? "HTTP" : "STDIO"}`}`
          .toLowerCase()
          .includes(term),
      )
    : entries;
  function select(value: string) {
    setTab(value);
    setQuery("");
    setEditor(undefined);
    if (mcp.value) mcp.setError("");
  }
  async function toggleSkill(skill: InstalledSkill, enabled: boolean) {
    setSaving(true);
    skills.setError("");
    try {
      await api.setSkillEnabled(skill.name, enabled);
      skills.setValue((current) =>
        current?.map((item) =>
          item.name === skill.name ? { ...item, enabled } : item,
        ),
      );
    } catch (error) {
      skills.setError(message(error));
    } finally {
      setSaving(false);
    }
  }
  async function save(change: Omit<McpChange, "revision">) {
    if (!mcp.value) return;
    setSaving(true);
    mcp.setError("");
    try {
      mcp.setValue(
        await api.saveMcp({ ...change, revision: mcp.value.revision }),
      );
      setEditor(undefined);
      setQuery("");
    } catch (error) {
      mcp.setError(message(error));
    } finally {
      setSaving(false);
    }
  }
  const search = isSkill ? t("搜索技能") : t("搜索 MCP");
  return (
    <section className="workbench-island @container" aria-label={t("插件")}>
      <div className="flex min-h-0 flex-1">
        <div
          className={`@container min-w-0 flex-1 ${preview && selected ? "hidden @min-[52rem]:flex" : "flex"}`}
        >
          <div className="mx-auto flex min-h-0 w-full max-w-[56rem] flex-1 flex-col px-[clamp(1rem,5cqi,4rem)] pt-[clamp(1.75rem,7cqh,5rem)]">
            <header className="flex items-start justify-between gap-2">
              <div>
                <h1 className="text-[clamp(1.625rem,3cqi,2rem)] leading-tight font-semibold tracking-tight">
                  {t("插件")}
                </h1>
                <p className="mt-2 text-base text-foreground/70">
                  {t("管理技能和 MCP")}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        ref={add}
                        disabled={saving || !!editor}
                        className="min-h-9 rounded-xl px-4 text-[0.9375rem]"
                      />
                    }
                  >
                    {t("添加")}
                    <ChevronDown />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() => {
                        select("skills");
                        setAdding("create");
                      }}
                    >
                      <Box />
                      {t("创建技能")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => {
                        select("skills");
                        setAdding("install");
                      }}
                    >
                      <Link2 />
                      {t("从链接安装")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!mcp.value}
                      onClick={() => {
                        select("mcp");
                        setEditor({});
                      }}
                    >
                      <Plug />
                      {t("添加服务器")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </header>
            <Tabs
              className="mt-8 flex-1 gap-0"
              value={tab}
              onValueChange={(value) => {
                if (!saving) select(String(value));
              }}
            >
              <div className="mb-5 flex flex-col items-start justify-between gap-3 @min-[34rem]:flex-row @min-[34rem]:items-center">
                <TabsList
                  className="min-h-9 gap-1 bg-transparent! p-0 [&_[data-slot=tabs-indicator]]:rounded-xl [&_[data-slot=tabs-indicator]]:border-none [&_[data-slot=tabs-indicator]]:bg-foreground/8! [&_[data-slot=tabs-indicator]]:shadow-none [&_[data-slot=tabs-trigger]]:rounded-xl [&_[data-slot=tabs-trigger]]:px-3.5 [&_[data-slot=tabs-trigger]]:text-[0.9375rem]"
                  aria-label={t("插件")}
                >
                  <TabsTrigger value="skills">
                    {t("技能")}{" "}
                    <span className="text-sm font-normal text-foreground/60 tabular-nums">
                      {skills.value?.length}
                    </span>
                  </TabsTrigger>
                  <TabsTrigger value="mcp">
                    MCP{" "}
                    <span className="text-sm font-normal text-foreground/60 tabular-nums">
                      {mcp.value?.servers.length}
                    </span>
                  </TabsTrigger>
                </TabsList>
                {!editor && (
                  <div className="flex w-full items-center gap-1 @min-[34rem]:w-auto">
                    <SearchInput
                      icon
                      wrapperClassName="flex-1 @min-[34rem]:w-60"
                      className="min-h-9 rounded-xl border-foreground/10 bg-foreground/3 text-sm shadow-none dark:bg-foreground/5"
                      aria-label={search}
                      placeholder={search}
                      value={query}
                      onChange={(event) => setQuery(event.currentTarget.value)}
                      onClear={() => setQuery("")}
                    />
                    {(!isSkill || catalog.error) && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title={t("刷新状态")}
                        aria-label={t("刷新状态")}
                        disabled={saving}
                        onClick={catalog.reload}
                      >
                        <RefreshCw />
                      </Button>
                    )}
                  </div>
                )}
              </div>
              <TabsContent key={tab} value={tab} className="flex flex-col">
                {editor ? (
                  <McpEditor
                    {...editor}
                    saving={saving}
                    error={mcp.error}
                    close={() => {
                      setEditor(undefined);
                      mcp.setError("");
                    }}
                    save={save}
                  />
                ) : (
                  <>
                    {catalog.error && (
                      <p role="alert" className="text-destructive">
                        {catalog.error}
                      </p>
                    )}
                    {!entries && !catalog.error && (
                      <p role="status">{t("正在加载…")}</p>
                    )}
                    {!isSkill && !!entries?.length && (
                      <p className="mb-2 text-xs text-muted-foreground">
                        {t(
                          "显示最近一次受信工作会话的连接结果。修改将在下一轮生效。",
                        )}
                      </p>
                    )}
                    {rows?.length === 0 && (
                      <p className="py-8 text-center text-muted-foreground">
                        {term
                          ? t("没有匹配项")
                          : isSkill
                            ? t("尚未安装技能")
                            : t("尚未添加服务器")}
                      </p>
                    )}
                    <ScrollArea key={query} className="min-h-0 flex-1">
                      <ul className="divide-y divide-foreground/7 pb-6">
                        {rows?.map((item) => {
                          const skill = "source" in item;
                          const description = skill
                            ? item.description
                            : [
                                item.http ? "HTTP" : "STDIO",
                                item.target,
                                status(item),
                              ]
                                .filter(Boolean)
                                .join(" · ");
                          const Icon = skill ? Box : Plug;
                          return (
                            <li
                              key={item.name}
                              className="relative flex items-center"
                            >
                              <Button
                                variant="ghost"
                                className="h-auto min-w-0 flex-1 justify-start gap-3 rounded-xl py-4 pr-1 pl-0 text-left font-normal hover:bg-foreground/3 focus-visible:ring-inset @min-[34rem]:gap-4 @min-[34rem]:py-5 dark:hover:bg-foreground/4"
                                disabled={saving}
                                aria-label={t("管理 {{name}}", {
                                  name: item.name,
                                })}
                                onClick={() => {
                                  if (skill) {
                                    setPreview(false);
                                    setDetail(item.name);
                                  } else {
                                    mcp.setError("");
                                    setEditor({ server: item });
                                  }
                                }}
                              >
                                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-foreground/5 text-foreground/75 @min-[34rem]:size-11">
                                  <Icon className="size-5" strokeWidth={1.65} />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span
                                    className="block truncate text-base leading-snug font-semibold"
                                    title={item.name}
                                  >
                                    {item.name}
                                  </span>
                                  <span
                                    title={description}
                                    className="mt-1 block truncate text-sm leading-normal text-foreground/70 @min-[34rem]:text-[0.9375rem]"
                                  >
                                    {description}
                                  </span>
                                </span>
                                {skill && (
                                  <span className="hidden text-sm text-foreground/60 @min-[26rem]:inline">
                                    {sourceName(item.source)}
                                  </span>
                                )}
                                <ChevronRight className="ml-14 size-4.5 text-foreground/50" />
                              </Button>
                              <Switch
                                className={`absolute right-10 ${toggleStyle}`}
                                checked={item.enabled}
                                disabled={saving}
                                aria-label={item.name}
                                onCheckedChange={(enabled) => {
                                  if (skill) void toggleSkill(item, enabled);
                                  else if (enabled) {
                                    mcp.setError("");
                                    setEditor({ server: item, enable: true });
                                  } else
                                    void save({
                                      name: item.name,
                                      enabled: false,
                                    });
                                }}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    </ScrollArea>
                  </>
                )}
              </TabsContent>
            </Tabs>
          </div>
        </div>
        {adding === "install" && (
          <InstallSkillDialog
            returnFocus={add}
            onClose={() => setAdding(undefined)}
            onInstalled={(name, items) => {
              skills.setValue(items);
              skills.setError("");
              setPreview(false);
              setDetail(name);
              setAdding(undefined);
            }}
          />
        )}
        {adding === "create" && (
          <CreateSkillDialog
            draft={{ name: "", description: "", body: "" }}
            returnFocus={add}
            onClose={() => setAdding(undefined)}
            onSaved={() => {
              setAdding(undefined);
              skills.reload();
            }}
          />
        )}
        {selected && (
          <SkillPreview
            key={selected.name}
            skill={selected}
            saving={saving}
            error={skills.error}
            toggle={(enabled) => void toggleSkill(selected, enabled)}
            preview={preview}
            setPreview={setPreview}
            close={() => setDetail(undefined)}
            onTry={onTry}
          />
        )}
      </div>
    </section>
  );
}

function SkillPreview({
  skill,
  saving,
  error,
  toggle,
  preview,
  setPreview,
  close,
  onTry,
}: {
  skill: InstalledSkill;
  saving: boolean;
  error: string;
  toggle: (enabled: boolean) => void;
  preview: boolean;
  setPreview: (value: boolean) => void;
  close: () => void;
  onTry: (name: string) => void;
}) {
  const [content, setContent] = useState<string>();
  const [failure, setFailure] = useState("");
  const [source, setSource] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api.skillFile(skill.name, controller.signal).then(
      (file) => setContent(file.content),
      (reason: unknown) => {
        if (!controller.signal.aborted) setFailure(message(reason));
      },
    );
    return () => controller.abort();
  }, [skill.name]);
  const metadata = content?.match(
    /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/,
  );
  const body = content?.slice(metadata?.[0].length ?? 0);
  const markdown =
    body !== undefined ? (
      <WorkbenchMarkdownPreview content={body} />
    ) : (
      !failure && <p role="status">{t("正在加载…")}</p>
    );
  if (preview)
    return (
      <aside
        className="flex min-w-0 w-full flex-col border-l bg-background p-5 @min-[52rem]:w-[46%]"
        aria-label="SKILL.md"
      >
        <header className="mb-5 flex items-center gap-2">
          <FileText className="size-4" />
          <span className="flex-1 text-sm font-medium">SKILL.md</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSource(!source)}
          >
            {source ? t("预览") : t("查看源代码")}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("关闭预览")}
            onClick={close}
          >
            <X />
          </Button>
        </header>
        <ScrollArea className="min-h-0 flex-1 text-[0.9375rem] leading-relaxed">
          {source ? (
            <pre className="whitespace-pre-wrap break-all">{content}</pre>
          ) : (
            <>
              {metadata && (
                <div className="mb-5 rounded-lg bg-muted p-3">
                  <h3 className="mb-2 text-xs text-muted-foreground">
                    {t("元数据")}
                  </h3>
                  <pre className="text-sm leading-relaxed whitespace-pre-wrap break-all">
                    {metadata[1]}
                  </pre>
                </div>
              )}
              {markdown}
            </>
          )}
        </ScrollArea>
      </aside>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="flex max-h-[88dvh] flex-col gap-5 rounded-2xl p-5 sm:max-w-[42rem] sm:p-6">
        <div className="flex items-center justify-between pr-9">
          <span className="grid size-11 place-items-center rounded-full bg-foreground/5 text-foreground/75">
            <Box className="size-5" strokeWidth={1.65} />
          </span>
          <Switch
            className={toggleStyle}
            aria-label={skill.name}
            checked={skill.enabled}
            disabled={saving}
            onCheckedChange={toggle}
          />
        </div>
        <div>
          <DialogTitle className="flex flex-wrap items-baseline gap-x-3 text-2xl font-semibold break-all">
            {skill.name}
            <span className="font-mono text-sm font-normal text-foreground/60">
              .{skill.source}/skills
            </span>
          </DialogTitle>
          <p
            className="mt-2 line-clamp-3 text-base text-foreground/70"
            title={skill.description}
          >
            {skill.description}
          </p>
        </div>
        <ScrollArea
          className="min-h-0 rounded-xl bg-foreground/4"
          viewportProps={{ style: { maxHeight: "44dvh" } }}
        >
          <div className="p-5 text-[0.9375rem] leading-relaxed break-words">
            {markdown}
          </div>
        </ScrollArea>
        {(error || failure) && (
          <p role="alert" className="text-sm text-destructive">
            {error || failure}
          </p>
        )}
        <div className="flex justify-between gap-2 [&_button]:min-h-9 [&_button]:rounded-xl [&_button]:px-3">
          <Button
            disabled={content === undefined}
            variant="outline"
            onClick={() => setPreview(true)}
          >
            <FileText />
            SKILL.md
          </Button>
          <Button
            disabled={!skill.enabled || saving || content === undefined}
            onClick={() => onTry(skill.name)}
          >
            <MessageCircle />
            {t("立即试用")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
