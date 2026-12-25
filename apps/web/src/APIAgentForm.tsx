import { t } from "./i18n";
import { useId, useState } from "react";
import { Plus } from "lucide-react";
import type { AIConfig, APIProfile } from "@neoread/core";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@neoread/ui/components/alert-dialog";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import { Input } from "@neoread/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import { randomUUID } from "@neoread/api";
const protocols = {
  openai: "OpenAI Chat Completions",
  responses: "OpenAI Responses",
  anthropic: "Anthropic Messages",
  gemini: "Google Gemini",
} as const;
type Protocol = keyof typeof protocols;
const tabLabels: Record<Protocol, string> = {
  openai: "Chat",
  responses: "Responses",
  anthropic: "Anthropic",
  gemini: "Gemini",
};
const isProtocol = (value: unknown): value is Protocol =>
  typeof value === "string" && value in protocols;
// The server reports the protocol in use; a legacy or empty value falls back to Chat Completions.
const savedProtocol = (connection: APIProfile): Protocol =>
  isProtocol(connection.protocol) ? connection.protocol : "openai";
const DEFAULT_API_URL = "https://api.deepseek.com";
const emptyProfile: APIProfile = { id: "", name: "", url: "", hasKey: false };

/**
 * Parses a Base URL the same way the server does: a host is required, and
 * userinfo, query strings and fragments are rejected.
 */
function parseAPIURL(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    if (!url.hostname || url.username || url.password || url.search || url.hash)
      return null;
    return url;
  } catch {
    return null;
  }
}

/** The server rejects addresses carrying userinfo, a query, or a fragment. */
export function isInvalidAPIURL(raw: string): boolean {
  return raw.trim() !== "" && parseAPIURL(raw) === null;
}

/** Plain HTTP outside loopback needs the user's explicit confirmation. */
export function isInsecureHTTPURL(raw: string): boolean {
  const url = parseAPIURL(raw);
  if (!url || url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  return host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]";
}

function defaultProfileName(url: string) {
  try {
    return new URL(url).host || t("API 连接");
  } catch {
    return t("API 连接");
  }
}

type ProfileConfig = Pick<AIConfig, "apiProfiles" | "activeAPIProfile">;

export function APIProfilesForm({
  config,
  disabled,
  onSave,
}: {
  config: ProfileConfig;
  disabled: boolean;
  onSave: (
    change: (latest: ProfileConfig) => ProfileConfig,
    connectionChanged: boolean,
  ) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const profiles = config.apiProfiles ?? [];
  const active = profiles.find(({ id }) => id === config.activeAPIProfile);
  const profile = adding || !active ? emptyProfile : active;
  return (
    <>
      {active && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select
            value={active.id}
            disabled={adding}
            // Read-only keeps the trigger's look while a save or refresh runs.
            readOnly={disabled}
            onValueChange={(id) => {
              if (id && id !== active.id)
                void onSave(
                  (latest) => ({ ...latest, activeAPIProfile: id }),
                  true,
                );
            }}
          >
            <SelectTrigger
              aria-label={t("API 连接模板")}
              className="min-w-0 flex-1"
            >
              <SelectValue className="truncate">{active.name}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {profiles.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {adding ? (
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              onClick={() => setAdding(false)}
            >
              {t("取消新增")}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                onClick={() => setAdding(true)}
              >
                <Plus />
                {t("新增模板")}
              </Button>
              <AlertDialog open={confirming} onOpenChange={setConfirming}>
                <AlertDialogTrigger
                  render={
                    <Button type="button" variant="ghost" disabled={disabled} />
                  }
                >
                  {t("删除")}
                </AlertDialogTrigger>
                <AlertDialogContent showCloseButton>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {t("删除 API 连接模板？")}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("将删除「{{name}}」及其保存的 API Key。", {
                        name: active.name,
                      })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter variant="action">
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={disabled}
                      onClick={async () => {
                        const saved = await onSave(
                          (latest) => ({
                            ...latest,
                            apiProfiles:
                              latest.apiProfiles?.filter(
                                ({ id }) => id !== active.id,
                              ) ?? [],
                          }),
                          true,
                        );
                        if (saved) setConfirming(false);
                      }}
                    >
                      {t("删除模板")}
                    </Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          )}
        </div>
      )}
      <APIAgentForm
        key={profile.id}
        profile={profile}
        disabled={disabled}
        onSave={async (edited) => {
          const id = profile.id || `profile-${randomUUID()}`;
          const next = { ...edited, id };
          const saved = await onSave(
            (latest) => {
              const profiles = latest.apiProfiles ?? [];
              if (profile.id && !profiles.some((item) => item.id === id))
                throw new Error(t("所选 API 连接模板不存在"));
              return {
                apiProfiles: profile.id
                  ? profiles.map((item) => (item.id === id ? next : item))
                  : [...profiles, next],
                activeAPIProfile: id,
              };
            },
            !profile.id ||
              edited.url !== profile.url ||
              edited.protocol !== profile.protocol ||
              !!edited.key,
          );
          if (saved) setAdding(false);
          return saved;
        }}
      />
    </>
  );
}

/** A saved key is never returned; leaving the field empty keeps it. */
export function APIAgentForm({
  profile,
  disabled,
  onSave,
}: {
  profile: APIProfile;
  disabled: boolean;
  onSave: (profile: APIProfile) => Promise<boolean>;
}) {
  const [name, setName] = useState(profile.name);
  const [url, setURL] = useState(profile.url || DEFAULT_API_URL);
  const [protocol, setProtocol] = useState<Protocol>(savedProtocol(profile));
  const [key, setKey] = useState("");
  const [allowInsecure, setAllowInsecure] = useState(
    Boolean(profile.allowInsecureHTTP) && isInsecureHTTPURL(profile.url),
  );
  const [saving, setSaving] = useState(false);
  // Busy fields stay read-only rather than disabled: disabled styling would
  // dim every field for the length of each save and refresh.
  const busy = disabled || saving;
  const id = useId();
  const sameAddress =
    url.trim().replace(/\/+$/, "") === profile.url.replace(/\/+$/, "");
  const invalid = isInvalidAPIURL(url);
  const insecure = isInsecureHTTPURL(url);
  const confirmed = insecure && allowInsecure;
  const savedConfirmed =
    isInsecureHTTPURL(profile.url) && Boolean(profile.allowInsecureHTTP);
  const changed =
    name.trim() !== profile.name ||
    url.trim() !== profile.url ||
    key.trim() !== "" ||
    protocol !== savedProtocol(profile) ||
    confirmed !== savedConfirmed;
  const defaultName = defaultProfileName(url.trim());
  const save = async () => {
    setSaving(true);
    try {
      const saved = await onSave({
        id: profile.id,
        name: name.trim() || defaultName,
        url: url.trim(),
        protocol,
        key: key.trim() || undefined,
        hasKey: !key.trim() && profile.hasKey,
        ...(confirmed ? { allowInsecureHTTP: true } : {}),
      });
      if (saved) setKey("");
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2"
      method="post"
      aria-label={t("API 连接")}
      onSubmit={(event) => {
        event.preventDefault();
        if (
          !disabled &&
          !saving &&
          changed &&
          !invalid &&
          !(insecure && !allowInsecure)
        )
          void save();
      }}
    >
      <label htmlFor={`${id}-name`} className="text-sm">
        {t("模板名称")}
      </label>
      <Input
        id={`${id}-name`}
        name="profileName"
        placeholder={defaultName}
        value={name}
        readOnly={busy}
        onChange={(event) => setName(event.target.value)}
      />
      <label htmlFor={`${id}-url`} className="text-sm">
        Base URL
      </label>
      <Input
        id={`${id}-url`}
        name="baseURL"
        required
        autoCorrect="off"
        autoCapitalize="none"
        aria-label="Base URL"
        autoComplete="off"
        spellCheck={false}
        value={url}
        readOnly={busy}
        onChange={(event) => {
          const value = event.target.value;
          setURL(value);
          if (value.trim() !== profile.url) setAllowInsecure(false);
        }}
      />
      {invalid ? (
        <>
          <span aria-hidden="true" />
          <p className="text-sm text-destructive" role="alert">
            {t("API 地址无效")}
          </p>
        </>
      ) : (
        insecure && (
          <>
            <span aria-hidden="true" />
            <div className="flex items-start gap-2 text-sm">
              <Checkbox
                id={`${id}-insecure`}
                checked={allowInsecure}
                disabled={busy}
                onCheckedChange={(checked) => setAllowInsecure(checked)}
              />
              <div className="min-w-0">
                <label htmlFor={`${id}-insecure`} className="block">
                  {t("我已确认该地址可信，允许使用明文 HTTP")}
                </label>
                <span className="block text-xs text-muted-foreground">
                  {t(
                    "API Key 与对话内容会以明文传输，请仅用于可信的局域网或内网服务。",
                  )}
                </span>
              </div>
            </div>
          </>
        )
      )}
      <span id={`${id}-protocol`} className="text-sm">
        {t("API 格式")}
      </span>
      <Tabs
        value={protocol}
        onValueChange={(value) => {
          if (!busy && isProtocol(value)) setProtocol(value);
        }}
      >
        <TabsList aria-labelledby={`${id}-protocol`} className="w-full">
          {Object.entries(protocols).map(([value, label]) => (
            <TabsTrigger key={value} value={value} type="button" title={label}>
              {tabLabels[value as Protocol]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <label htmlFor={`${id}-key`} className="text-sm">
        API Key
      </label>
      <div className="flex gap-2">
        <Input
          id={`${id}-key`}
          name="apiKey"
          aria-label="API Key"
          type="password"
          autoComplete="off"
          placeholder={
            profile.hasKey
              ? sameAddress
                ? t("已保存，留空保持不变")
                : t("地址已更改，请重新填写 API Key")
              : "API Key"
          }
          value={key}
          readOnly={busy}
          onChange={(event) => setKey(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={busy || !changed || invalid || (insecure && !allowInsecure)}
        >
          {t("保存")}
        </Button>
      </div>
    </form>
  );
}

/** Adds a model ID that the endpoint's /models list does not include. */
export function APIModelForm({
  disabled,
  onAdd,
}: {
  disabled: boolean;
  onAdd: (id: string) => Promise<void>;
}) {
  const [id, setID] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <form
      className="mt-2 flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const model = id.trim();
        if (!model) return;
        setSaving(true);
        void onAdd(model)
          .then(() => setID(""))
          .finally(() => setSaving(false));
      }}
    >
      <Input
        aria-label={t("添加模型 ID")}
        placeholder={t("手动添加模型 ID")}
        autoComplete="off"
        spellCheck={false}
        value={id}
        disabled={disabled || saving}
        onChange={(event) => setID(event.target.value)}
      />
      <Button
        type="submit"
        size="icon"
        variant="outline"
        aria-label={t("添加模型 ID")}
        title={t("添加模型 ID")}
        disabled={disabled || saving || !id.trim()}
      >
        <Plus />
      </Button>
    </form>
  );
}
