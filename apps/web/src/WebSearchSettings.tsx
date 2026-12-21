import { t } from "./i18n";
import { useEffect, useId, useRef, useState } from "react";
import type { WebSearchConfig } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";

const defaultURL = "https://api.deepseek.com";
const keenableURL = "https://api.keenable.ai";
const defaults: WebSearchConfig = {
  provider: "auto",
  url: defaultURL,
  hasKey: false,
};
const normalizeURL = (url: string) =>
  url.trim().replace(/\/+$/, "") || defaultURL;
// Keenable has a fixed address. A saved key stays with its address, so switching
// between services never sends one service's key to the other.
const providerURL = (provider: WebSearchConfig["provider"], url: string) =>
  provider === "keenable"
    ? keenableURL
    : provider === "deepseek" && normalizeURL(url) === keenableURL
      ? defaultURL
      : url;

export function WebSearchSettings({
  value,
  disabled,
  onSave,
}: {
  value?: WebSearchConfig;
  disabled: boolean;
  onSave: (value: WebSearchConfig) => Promise<boolean>;
}) {
  const id = useId();
  const saved = useRef(value ?? defaults);
  const queue = useRef(Promise.resolve());
  const providerPending = useRef(0);
  const config = value ?? defaults;
  const savedProvider = config.provider || "auto";
  const [provider, setProvider] = useState(savedProvider);
  // A draft key belongs only to the service and address where it was entered.
  const [draft, setDraft] = useState<{ url: string; key: string }>();
  const url = draft?.url ?? providerURL(provider, config.url || defaultURL);
  const key = draft?.key ?? "";
  const [error, setError] = useState("");
  const [pending, setPending] = useState(0);
  useEffect(() => {
    saved.current = config;
  }, [config]);
  useEffect(() => {
    if (!providerPending.current && provider !== savedProvider) {
      setProvider(savedProvider);
      setDraft(undefined);
    }
  }, [savedProvider, provider]);

  // Serialize patches against the last accepted configuration, so a blur save
  // and a switch click cannot overwrite one another or reuse a stale key.
  const persist = (
    change: (latest: WebSearchConfig) => WebSearchConfig | undefined,
  ) => {
    setPending((n) => n + 1);
    const task = queue.current.then(async () => {
      const next = change(saved.current);
      if (!next) {
        setPending((n) => n - 1);
        return false;
      }
      let ok = false;
      try {
        ok = await onSave(next);
      } catch {
        /* The parent normally reports details. */
      }
      if (ok) {
        saved.current = {
          ...next,
          key: undefined,
          hasKey: !!next.key || next.hasKey,
        };
        setError("");
      } else setError(t("联网设置保存失败，请重试。"));
      setPending((n) => n - 1);
      return ok;
    });
    queue.current = task.then(() => {});
    return task;
  };
  const saveProvider = (next: typeof provider, removeKey = false) => {
    setProvider(next);
    setDraft(undefined);
    providerPending.current++;
    void persist((latest) => {
      const url = providerURL(next, latest.url);
      return {
        provider: next,
        url,
        hasKey:
          !removeKey &&
          latest.hasKey &&
          normalizeURL(latest.url) === normalizeURL(url),
      };
    }).then(() => {
      const accepted = saved.current.provider || "auto";
      if (!--providerPending.current && next !== accepted) {
        setProvider(accepted);
        setDraft(undefined);
      }
    });
  };
  const addressChanged = normalizeURL(url) !== normalizeURL(config.url);
  const needsNewKey = config.hasKey && addressChanged && !key.trim();
  const saveAPI = () => {
    const endpoint = normalizeURL(url),
      secret = key.trim();
    if (!draft || needsNewKey || (!addressChanged && !secret)) return;
    void persist((latest) => {
      // A preceding service switch may have failed, or a queued blur may
      // have just saved a key for a different address.
      if (latest.provider !== provider || (!secret && latest.hasKey)) return;
      return {
        provider,
        url: endpoint,
        key: secret || undefined,
        hasKey: false,
      };
    }).then((ok) => {
      if (ok) setDraft((current) => (current === draft ? undefined : current));
    });
  };
  return (
    <section
      aria-labelledby={`${id}-title`}
      aria-busy={pending > 0}
      className="@container"
    >
      <h3 id={`${id}-title`} className="mb-3 text-sm font-medium">
        {t("联网搜索")}
      </h3>
      <div className="space-y-3">
        <div className="grid grid-cols-1 items-center gap-x-4 gap-y-2 @md:grid-cols-[auto_minmax(0,1fr)]">
          <span id={`${id}-mode`} className="text-sm">
            {t("搜索模式")}
          </span>
          <Tabs
            value={provider === "off" ? "off" : "auto"}
            className="w-full @md:ml-auto @md:max-w-sm"
            onValueChange={(next: unknown) => {
              if (next === "auto" || next === "off") saveProvider(next);
            }}
          >
            <TabsList
              aria-labelledby={`${id}-mode`}
              className="grid w-full grid-cols-2"
            >
              <TabsTrigger value="auto" disabled={disabled}>
                {t("自动")}
              </TabsTrigger>
              <TabsTrigger value="off" disabled={disabled}>
                {t("关闭")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {provider !== "off" && (
            <>
              <span id={`${id}-fallback`} className="text-sm">
                {t("自定义备用服务")}
              </span>
              <Tabs
                value={provider}
                className="w-full @md:ml-auto @md:max-w-sm"
                onValueChange={(next: unknown) => {
                  if (
                    next === "auto" ||
                    next === "deepseek" ||
                    next === "keenable"
                  )
                    saveProvider(next);
                }}
              >
                <TabsList
                  aria-labelledby={`${id}-fallback`}
                  className="grid w-full grid-cols-[1fr_1.5fr_1.5fr]"
                >
                  <TabsTrigger value="auto" disabled={disabled}>
                    {t("无")}
                  </TabsTrigger>
                  <TabsTrigger value="deepseek" disabled={disabled}>
                    DeepSeek
                  </TabsTrigger>
                  <TabsTrigger value="keenable" disabled={disabled}>
                    Keenable
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </>
          )}
          {provider === "deepseek" && (
            <>
              <label htmlFor={`${id}-url`} className="text-sm">
                {t("API 地址")}
              </label>
              <Input
                id={`${id}-url`}
                value={url}
                disabled={disabled}
                onChange={(event) =>
                  setDraft({ url: event.target.value, key: "" })
                }
                onBlur={saveAPI}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder={defaultURL}
              />
            </>
          )}
          {(provider === "deepseek" || provider === "keenable") && (
            <>
              <label htmlFor={`${id}-key`} className="text-sm">
                API Key
              </label>
              <Input
                id={`${id}-key`}
                type="password"
                value={key}
                disabled={disabled}
                onChange={(event) => setDraft({ url, key: event.target.value })}
                onBlur={saveAPI}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                autoComplete="off"
                placeholder={
                  value?.hasKey && !addressChanged
                    ? t("已保存，留空保持不变")
                    : t("填写 API Key 启用备用服务")
                }
              />
            </>
          )}
        </div>
        <div className="space-y-1 text-xs leading-5 text-muted-foreground">
          {provider === "off" ? (
            <p>{t("已为所有模型关闭联网搜索和网页读取。")}</p>
          ) : (
            <>
              <p>
                {t("自动模式无需 API Key，按顺序尝试公共服务，成功即停止。")}
              </p>
              <p>
                {t(
                  "搜索词发送至：Parallel → Exa → Firecrawl → Keenable → DuckDuckGo",
                )}
                <br />
                {t("网页地址发送至：Parallel → Keenable")}
              </p>
              <p>
                {t(
                  "仅当公共服务都失败时，才会使用已选备用服务的 API Key，可能产生费用。未填 Key 则不再尝试。",
                )}
              </p>
              {needsNewKey && (
                <p>{t("地址已更改，填写此服务的 API Key 后自动保存。")}</p>
              )}
            </>
          )}
        </div>
        {config.hasKey && provider === savedProvider && (
          <div className="flex justify-end">
            <Button
              type="button"
              variant="destructive-ghost"
              size="sm"
              disabled={disabled}
              onClick={() =>
                saveProvider(provider === "off" ? "off" : "auto", true)
              }
            >
              {t("移除 API Key")}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
