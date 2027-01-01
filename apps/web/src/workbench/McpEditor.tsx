import { useRef, useState } from "react";
import type { McpChange, McpSettings } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { Switch } from "@neoread/ui/components/switch";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { t } from "../i18n";

type Row = { id: number; savedIndex?: number; savedKey?: string };

export function McpEditor({
  server,
  enable,
  saving,
  error,
  close,
  save,
}: {
  server?: McpSettings["servers"][number];
  enable?: boolean;
  saving: boolean;
  error: string;
  close: () => void;
  save: (change: Omit<McpChange, "revision">) => Promise<void>;
}) {
  const [http, setHttp] = useState(server?.http ?? true);
  const [clear, setClear] = useState(false);
  const [problem, setProblem] = useState("");
  const [args, setArgs] = useState<Row[]>(() =>
    Array.from({ length: server?.argCount ?? 0 }, (_, i) => ({
      id: i,
      savedIndex: i,
    })),
  );
  const [env, setEnv] = useState<Row[]>(
    () => server?.envKeys?.map((savedKey, id) => ({ id, savedKey })) ?? [],
  );
  const next = useRef(Math.max(args.length, env.length));
  const enabled = !!(enable || server?.enabled);
  const title = enable
    ? t("启用 {{name}}？", { name: server?.name })
    : server
      ? t("管理 {{name}}", { name: server.name })
      : t("添加服务器");
  function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    const field = (key: string) => {
      const value = data.get(key);
      return typeof value === "string" ? value : "";
    };
    const change: Omit<McpChange, "revision"> = {
      name: server?.name ?? field("name").trim(),
      create: !server,
      enabled,
      confirmed: enabled,
    };
    setProblem("");
    if (!enable) {
      if (http) {
        change.url = field("url").trim();
        change.bearer = field("bearer");
        change.clearBearer = clear;
      } else {
        change.command = field("command").trim();
        const keep: Record<string, number> = {};
        change.args = args.map(({ id, savedIndex }, index) => {
          const value = field(`arg-${id}`);
          if (!value && savedIndex !== undefined) keep[index] = savedIndex;
          return value;
        });
        change.keepArgs = keep;
        const variables = new Map<string, string | null>();
        for (const { id, savedKey } of env) {
          const key = savedKey ?? field(`key-${id}`).trim();
          if (variables.has(key)) {
            setProblem(t("环境变量名不能重复"));
            return;
          }
          variables.set(key, field(`value-${id}`) || null);
        }
        change.env = Object.fromEntries(variables);
      }
    }
    void save(change);
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <form
        onSubmit={submit}
        className="grid gap-6 px-1 pb-10 text-[0.9375rem] leading-relaxed [&_input]:min-h-10 [&_input]:rounded-xl [&_input]:border-foreground/10 [&_input]:bg-foreground/4 [&_input]:px-3 [&_input]:text-[0.9375rem] [&_input]:shadow-none [&_input]:dark:bg-foreground/6 [&_legend]:font-medium"
      >
        <Button
          className="-ml-2 justify-self-start text-sm text-foreground/70"
          type="button"
          size="sm"
          variant="ghost"
          disabled={saving}
          onClick={close}
        >
          <ArrowLeft />
          {t("返回")}
        </Button>
        <h2 className="text-2xl font-semibold tracking-tight break-all">
          {title}
        </h2>
        {server?.target && (
          <p className="-mt-4 break-all text-foreground/70">{server.target}</p>
        )}
        {!enable && (
          <>
            {!server && (
              <>
                <label className="grid gap-2">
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
                  onValueChange={(value) => {
                    setHttp(value === "http");
                    setProblem("");
                  }}
                >
                  <TabsList>
                    <TabsTrigger value="http">HTTP</TabsTrigger>
                    <TabsTrigger value="stdio">{t("本地命令")}</TabsTrigger>
                  </TabsList>
                </Tabs>
              </>
            )}
            <label className="grid gap-2">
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
            <details key={String(http)} open={!!server}>
              <summary className="cursor-pointer text-foreground/75">
                {t("高级设置")}
              </summary>
              {http ? (
                <div className="mt-4 grid gap-3">
                  <label className="grid gap-2">
                    {t("访问令牌")}
                    <Input
                      type="password"
                      name="bearer"
                      disabled={clear}
                      autoComplete="new-password"
                      placeholder={server ? t("留空保留原值") : "Bearer token"}
                    />
                    <span className="text-xs text-muted-foreground">
                      {t("令牌将保存在本地 MCP 配置文件中。")}
                    </span>
                  </label>
                  {server && (
                    <label className="flex items-center justify-between">
                      {t("移除访问令牌")}
                      <Switch checked={clear} onCheckedChange={setClear} />
                    </label>
                  )}
                </div>
              ) : (
                <>
                  <fieldset className="mt-5 grid min-w-0 gap-2.5">
                    <legend className="mb-2">{t("参数")}</legend>
                    {args.map(({ id, savedIndex }, index) => (
                      <div className="flex items-center gap-2" key={id}>
                        <Input
                          name={`arg-${id}`}
                          aria-label={t("参数 {{index}}", { index: index + 1 })}
                          autoComplete="off"
                          required={savedIndex === undefined}
                          placeholder={
                            savedIndex === undefined
                              ? "--port"
                              : t("留空保留原值")
                          }
                        />
                        <Button
                          aria-label={t("移除参数 {{index}}", {
                            index: index + 1,
                          })}
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          onClick={() =>
                            setArgs(args.filter((row) => row.id !== id))
                          }
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ))}
                    <Button
                      type="button"
                      className="min-h-9 rounded-xl"
                      variant="secondary"
                      onClick={() => setArgs([...args, { id: next.current++ }])}
                    >
                      <Plus />
                      {t("添加参数")}
                    </Button>
                  </fieldset>
                  <fieldset className="mt-6 grid min-w-0 gap-2.5">
                    <legend className="mb-2">{t("环境变量")}</legend>
                    {env.map(({ id, savedKey }, index) => (
                      <div className="flex items-center gap-2" key={id}>
                        <Input
                          name={`key-${id}`}
                          aria-label={t("变量名 {{index}}", {
                            index: index + 1,
                          })}
                          defaultValue={savedKey}
                          readOnly={!!savedKey}
                          required
                          autoComplete="off"
                          pattern="[A-Za-z_][A-Za-z0-9_]*"
                          placeholder="API_KEY"
                        />
                        <Input
                          name={`value-${id}`}
                          aria-label={t("变量值 {{index}}", {
                            index: index + 1,
                          })}
                          required={!savedKey}
                          type="password"
                          autoComplete="new-password"
                          placeholder={
                            savedKey ? t("留空保留原值") : t("变量值")
                          }
                        />
                        <Button
                          aria-label={t("移除变量 {{index}}", {
                            index: index + 1,
                          })}
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          onClick={() =>
                            setEnv(env.filter((row) => row.id !== id))
                          }
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ))}
                    <Button
                      type="button"
                      className="min-h-9 rounded-xl"
                      variant="secondary"
                      onClick={() => setEnv([...env, { id: next.current++ }])}
                    >
                      <Plus />
                      {t("添加环境变量")}
                    </Button>
                  </fieldset>
                </>
              )}
            </details>
          </>
        )}
        {enabled && (
          <p className="text-sm leading-relaxed text-foreground/75">
            {t(
              "完全访问并信任扩展的工作会话会自动连接此服务器，可能执行命令或向外部服务发送数据。请仅启用你信任的服务器。",
            )}
          </p>
        )}
        {(problem || error) && (
          <p role="alert" className="text-destructive">
            {problem || error}
          </p>
        )}
        <Button
          className="min-h-9 justify-self-end rounded-xl px-4"
          type="submit"
          disabled={saving}
        >
          {enable ? t("信任并启用") : enabled ? t("信任并保存") : t("保存")}
        </Button>
      </form>
    </ScrollArea>
  );
}
