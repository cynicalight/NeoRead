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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { Input } from "@neoread/ui/components/input";
import { Switch } from "@neoread/ui/components/switch";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import { Textarea } from "@neoread/ui/components/textarea";
import { Pencil, Plus, RefreshCw } from "lucide-react";
import { CreateSkillDialog } from "./chat/CreateSkillDialog";
import { t } from "./i18n";

function message(error: unknown) {
  return error instanceof Error ? error.message : t("无法加载设置");
}

function useSettings<T>(load: (signal: AbortSignal) => Promise<T>) {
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
  const reload = () => {
    setValue(undefined);
    setError("");
    setRevision((n) => n + 1);
  };
  return { value, setValue, error, setError, reload };
}

export function SkillSettings() {
  const { value, setValue, error, setError, reload } = useSettings(
    api.installedSkills,
  );
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  async function toggle(skill: InstalledSkill, enabled: boolean) {
    setSaving(true);
    setError("");
    try {
      await api.setSkillEnabled(skill.name, enabled);
      setValue((current) =>
        current?.map((item) =>
          item.name === skill.name ? { ...item, enabled } : item,
        ),
      );
    } catch (failure) {
      setError(message(failure));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div id="settings-skills" data-settings-block>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-medium">{t("已安装")}</h3>
        <div className="flex items-center gap-2">
          <Button
            ref={add}
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => setCreating(true)}
          >
            <Plus />
            {t("创建技能")}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!value && !error && <p role="status">{t("正在加载…")}</p>}
      {value?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("尚未安装技能")}</p>
      )}
      <ul className="divide-y">
        {value?.map((skill) => (
          <li key={skill.name} className="flex items-center gap-4 py-3 pr-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate text-sm font-medium">
                  {skill.name}
                </span>
                <span className="text-xs text-muted-foreground">
                  .{skill.source}
                </span>
              </div>
              <p
                className="mt-1 line-clamp-2 text-xs text-muted-foreground break-words"
                title={skill.description}
              >
                {skill.description}
              </p>
            </div>
            <Switch
              checked={skill.enabled}
              aria-label={skill.name}
              disabled={saving}
              onCheckedChange={(checked) => void toggle(skill, checked)}
            />
          </li>
        ))}
      </ul>
      {creating && (
        <CreateSkillDialog
          draft={{ name: "", description: "", body: "" }}
          returnFocus={add}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            reload();
          }}
        />
      )}
    </div>
  );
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

type Editor = { server?: Server; enable?: boolean };
export function McpServerSettings() {
  const { value, setValue, error, setError, reload } = useSettings(
    api.mcpSettings,
  );
  const [editor, setEditor] = useState<Editor>();
  const [saving, setSaving] = useState(false);
  async function save(change: McpChange) {
    setSaving(true);
    setError("");
    try {
      setValue(await api.saveMcp(change));
      setEditor(undefined);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div id="settings-mcp" data-settings-block>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-medium">{t("MCP 服务器")}</h3>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("刷新状态")}
            title={t("刷新状态")}
            disabled={saving}
            onClick={reload}
          >
            <RefreshCw />
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!value || saving}
            onClick={() => {
              setError("");
              setEditor({});
            }}
          >
            <Plus />
            {t("添加服务器")}
          </Button>
        </div>
      </div>
      {!editor && error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!value && !error && <p role="status">{t("正在加载…")}</p>}
      {value && (
        <>
          <p className="text-xs text-muted-foreground">
            {value.servers.length
              ? t("显示最近一次受信工作会话的连接结果。修改将在下一轮生效。")
              : t("尚未添加服务器")}
          </p>
          <ul className="divide-y">
            {value.servers.map((server) => (
              <li
                key={server.name}
                className="flex items-center gap-4 py-3 pr-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">
                    {server.name}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {server.http ? "HTTP" : "STDIO"}
                    {server.target && ` · ${server.target}`} ·{" "}
                    <span
                      className={
                        server.state === "failed"
                          ? "text-destructive"
                          : undefined
                      }
                    >
                      {status(server)}
                    </span>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={saving}
                  aria-label={t("管理 {{name}}", { name: server.name })}
                  title={t("管理服务器")}
                  onClick={() => {
                    setError("");
                    setEditor({ server });
                  }}
                >
                  <Pencil />
                </Button>
                <Switch
                  aria-label={server.name}
                  checked={server.enabled}
                  disabled={saving}
                  onCheckedChange={(enabled) => {
                    setError("");
                    if (enabled) setEditor({ server, enable: true });
                    else
                      void save({
                        name: server.name,
                        enabled: false,
                        revision: value.revision,
                      });
                  }}
                />
              </li>
            ))}
          </ul>
          {editor && (
            <McpEditor
              {...editor}
              saving={saving}
              error={error}
              close={() => {
                setEditor(undefined);
                setError("");
              }}
              save={(change) =>
                void save({ ...change, revision: value.revision })
              }
            />
          )}
        </>
      )}
    </div>
  );
}

function McpEditor({
  server,
  enable,
  saving,
  error,
  close,
  save,
}: Editor & {
  saving: boolean;
  error: string;
  close: () => void;
  save: (change: Omit<McpChange, "revision">) => void;
}) {
  const [http, setHttp] = useState(server?.http ?? true);
  const enabled = enable || !!server?.enabled;
  const [clear, setClear] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-md"
        showCloseButton={!saving}
      >
        <DialogHeader>
          <DialogTitle>
            {enable
              ? t("启用 {{name}}？", { name: server?.name })
              : server
                ? t("管理 {{name}}", { name: server.name })
                : t("添加服务器")}
          </DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            if (saving) return;
            const data = new FormData(event.currentTarget);
            const field = (key: string) => {
              const value = data.get(key);
              return typeof value === "string" ? value : "";
            };
            const args = field("args");
            save({
              name: server?.name ?? field("name").trim(),
              create: !server,
              enabled,
              confirmed: enabled,
              ...(http
                ? {
                    url: field("url").trim(),
                    bearer: field("bearer"),
                    clearBearer: clear,
                  }
                : {
                    command: field("command").trim(),
                    args: args ? args.split(/\r?\n/) : clear ? [] : undefined,
                  }),
            });
          }}
        >
          {server?.target && (
            <p className="break-all text-muted-foreground">{server.target}</p>
          )}
          {!enable && (
            <>
              {!server && (
                <>
                  <label className="grid gap-1.5">
                    {t("名称")}
                    <Input
                      name="name"
                      pattern="[a-zA-Z0-9_\-]+"
                      maxLength={64}
                      required
                      autoComplete="off"
                      placeholder="my-server"
                    />
                  </label>
                  <Tabs
                    value={http ? "http" : "stdio"}
                    onValueChange={(value) => setHttp(value === "http")}
                  >
                    <TabsList>
                      <TabsTrigger value="http">HTTP</TabsTrigger>
                      <TabsTrigger value="stdio">{t("本地命令")}</TabsTrigger>
                    </TabsList>
                  </Tabs>
                </>
              )}
              <label className="grid gap-1.5">
                {http ? t("服务器地址") : t("启动命令")}
                <Input
                  key={String(http)}
                  type={http ? "url" : "text"}
                  name={http ? "url" : "command"}
                  required={!server}
                  autoComplete="off"
                  placeholder={
                    server
                      ? t("留空保留原值")
                      : http
                        ? "https://example.com/mcp"
                        : "npx"
                  }
                />
              </label>
              <details>
                <summary className="cursor-pointer text-muted-foreground">
                  {t("高级设置")}
                </summary>
                <div className="mt-3 grid gap-3">
                  {http ? (
                    <label className="grid gap-1.5">
                      {t("访问令牌")}
                      <Input
                        type="password"
                        name="bearer"
                        disabled={clear}
                        autoComplete="new-password"
                        placeholder={
                          server ? t("留空保留原值") : "Bearer token"
                        }
                      />
                      <span className="text-xs text-muted-foreground">
                        {t("令牌将保存在本地 MCP 配置文件中。")}
                      </span>
                    </label>
                  ) : (
                    <label className="grid gap-1.5">
                      {t("参数（每行一个）")}
                      <Textarea
                        name="args"
                        disabled={clear}
                        placeholder={
                          server
                            ? t("更换命令时请重新填写参数")
                            : "-y\nmy-mcp-server"
                        }
                      />
                    </label>
                  )}
                  {server && (
                    <label className="flex items-center justify-between">
                      {http ? t("移除访问令牌") : t("清空参数")}
                      <Switch checked={clear} onCheckedChange={setClear} />
                    </label>
                  )}
                </div>
              </details>
            </>
          )}
          {enabled && (
            <p className="text-sm">
              {t(
                "完全访问并信任扩展的工作会话会自动连接此服务器，可能执行命令或向外部服务发送数据。请仅启用你信任的服务器。",
              )}
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter variant="action">
            <Button type="submit" disabled={saving}>
              {enable ? t("信任并启用") : enabled ? t("信任并保存") : t("保存")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
