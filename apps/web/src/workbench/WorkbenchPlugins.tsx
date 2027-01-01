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
  const [creating, setCreating] = useState(false);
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
          <div className="mx-auto flex min-h-0 w-full max-w-[58rem] flex-1 flex-col px-[clamp(1rem,7cqw,4rem)] pt-[clamp(1.5rem,7cqh,4.5rem)]">
            <header className="flex items-start justify-between gap-2">
              <div>
                <h1 className="text-2xl font-medium tracking-tight">
                  {t("插件")}
                </h1>
                <p className="mt-1.5 text-sm text-muted-foreground">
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
                        className="rounded-lg"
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
                        setCreating(true);
                      }}
                    >
                      <Box />
                      {t("创建技能")}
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
              <div className="mb-6 flex flex-col items-start justify-between gap-3 @min-[34rem]:flex-row @min-[34rem]:items-center">
                <TabsList
                  className="gap-1 bg-transparent p-0 dark:bg-transparent [&_[data-slot=tabs-indicator]]:border-none [&_[data-slot=tabs-indicator]]:bg-foreground/7 [&_[data-slot=tabs-indicator]]:shadow-none"
                  aria-label={t("插件")}
                >
                  <TabsTrigger className="px-3" value="skills">
                    {t("技能")}{" "}
                    <span className="font-normal text-muted-foreground">
                      {skills.value?.length}
                    </span>
                  </TabsTrigger>
                  <TabsTrigger className="px-3" value="mcp">
                    MCP{" "}
                    <span className="font-normal text-muted-foreground">
                      {mcp.value?.servers.length}
                    </span>
                  </TabsTrigger>
                </TabsList>
                {!editor && (
                  <div className="flex w-full items-center gap-1 @min-[34rem]:w-auto">
                    <SearchInput
                      icon
                      wrapperClassName="flex-1 @min-[34rem]:w-56"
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
                      <ul className="divide-y divide-border/70 pb-6">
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
                                className="h-auto min-w-0 flex-1 justify-start gap-3 rounded-none py-3.5 pr-1 pl-0 text-left font-normal focus-visible:ring-inset"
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
                                <span className="grid size-9 shrink-0 place-items-center rounded-xl border text-muted-foreground">
                                  <Icon className="size-4.5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span
                                    className="block truncate font-medium"
                                    title={item.name}
                                  >
                                    {item.name}
                                  </span>
                                  <span
                                    title={description}
                                    className="mt-0.5 block truncate text-[13px] text-muted-foreground"
                                  >
                                    {description}
                                  </span>
                                </span>
                                {skill && (
                                  <span className="text-xs text-muted-foreground">
                                    .{item.source}
                                  </span>
                                )}
                                <ChevronRight className="ml-12 text-muted-foreground" />
                              </Button>
                              <Switch
                                className="absolute right-9"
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
        {creating && (
          <CreateSkillDialog
            draft={{ name: "", description: "", body: "" }}
            returnFocus={add}
            onClose={() => setCreating(false)}
            onSaved={() => {
              setCreating(false);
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
        <ScrollArea className="min-h-0 flex-1 text-sm">
          {source ? (
            <pre className="whitespace-pre-wrap break-all">{content}</pre>
          ) : (
            <>
              {metadata && (
                <div className="mb-5 rounded-lg bg-muted p-3">
                  <h3 className="mb-2 text-xs text-muted-foreground">
                    {t("元数据")}
                  </h3>
                  <pre className="whitespace-pre-wrap break-all text-xs">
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
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-[38rem]">
        <div className="flex items-center justify-between pr-9">
          <span className="grid size-10 place-items-center rounded-full border">
            <Box className="size-5" />
          </span>
          <Switch
            aria-label={skill.name}
            checked={skill.enabled}
            disabled={saving}
            onCheckedChange={toggle}
          />
        </div>
        <div>
          <DialogTitle className="break-all text-lg">{skill.name}</DialogTitle>
          <p
            className="mt-1 line-clamp-3 text-sm text-muted-foreground"
            title={skill.description}
          >
            {skill.description}
          </p>
        </div>
        <ScrollArea
          className="min-h-0 rounded-xl bg-foreground/4"
          viewportProps={{ style: { maxHeight: "44dvh" } }}
        >
          <div className="p-4 text-sm break-words">{markdown}</div>
        </ScrollArea>
        {(error || failure) && (
          <p role="alert" className="text-sm text-destructive">
            {error || failure}
          </p>
        )}
        <div className="flex justify-between gap-2">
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
