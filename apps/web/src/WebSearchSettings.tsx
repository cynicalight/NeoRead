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
  const [provider, setProvider] = useState(config.provider);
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
    if (!providerPending.current && provider !== config.provider) {
      setProvider(config.provider);
      setDraft(undefined);
    }
  }, [config.provider, provider]);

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
  const saveProvider = (
    next: WebSearchConfig["provider"],
    removeKey = false,
  ) => {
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
      if (!--providerPending.current && next !== saved.current.provider) {
        setProvider(saved.current.provider);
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
          <span id={`${id}-provider`} className="text-sm">
            {t("搜索服务")}
          </span>
          <Tabs
            value={provider || "off"}
            className="w-full @md:ml-auto @md:max-w-sm"
            onValueChange={(next) => {
              if (
                next === "auto" ||
                next === "off" ||
                next === "deepseek" ||
                next === "keenable"
              )
                saveProvider(next === "off" ? "" : next);
            }}
          >
            <TabsList
              aria-labelledby={`${id}-provider`}
              className="grid w-full auto-rows-[26px] grid-cols-2 group-data-[orientation=horizontal]/tabs:h-auto @xs:grid-cols-[1fr_1fr_1.5fr_1.5fr]"
            >
              <TabsTrigger value="auto" disabled={disabled}>
                {t("自动")}
              </TabsTrigger>
              <TabsTrigger value="off" disabled={disabled}>
                {t("关闭")}
              </TabsTrigger>
              <TabsTrigger value="deepseek" disabled={disabled}>
                DeepSeek
              </TabsTrigger>
              <TabsTrigger value="keenable" disabled={disabled}>
                Keenable
              </TabsTrigger>
            </TabsList>
          </Tabs>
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
                    : provider === "keenable"
                      ? t("可选，用于提高限额")
                      : t("填写此搜索服务的 API Key")
                }
              />
            </>
          )}
        </div>
        {provider && (
          <p className="text-xs leading-5 text-muted-foreground">
            {provider === "auto"
              ? t(
                  "无需 API Key。搜索词可能发送至 Parallel、Exa、Firecrawl、Keenable 或 DuckDuckGo，网页地址可能发送至 Parallel 或 Keenable。",
                )
              : provider === "keenable"
                ? t(
                    "Keenable 无需 API Key 即可搜索和读取网页，Key 仅用于提高限额。",
                  )
                : needsNewKey
                  ? t("地址已更改，填写此服务的 API Key 后自动保存。")
                  : !config.hasKey && !key
                    ? t("填写搜索 API Key 后自动启用。")
                    : t("联网搜索与聊天模型分开配置，互不影响。")}
          </p>
        )}
        {config.hasKey && provider === config.provider && (
          <div className="flex justify-end">
            <Button
              type="button"
              variant="destructive-ghost"
              size="sm"
              disabled={disabled}
              onClick={() =>
                saveProvider(provider === "deepseek" ? "auto" : provider, true)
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
