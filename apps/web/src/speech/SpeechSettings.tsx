import { useState } from "react";
import { RefreshCw } from "lucide-react";
import type { SpeechConfig, SpeechOption, SpeechUpdate } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import { t } from "../i18n";
import {
  endpoint,
  localSpeech,
  nativeProvider,
  providers,
  systemSpeech,
  useSpeechModels,
  type Provider,
  type Draft,
} from "./providers";

function SpeechSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value?: string;
  options: SpeechOption[];
  onChange: (id: string) => void;
}) {
  const current = options.find((option) => option.id === value);
  return (
    <Select value={value ?? null} onValueChange={(id) => id && onChange(id)}>
      <SelectTrigger
        aria-label={label}
        title={value}
        className={value === undefined ? "shrink-0 text-xs" : "w-full min-w-0"}
      >
        <SelectValue className="min-w-0">
          <span className="truncate">{current?.name || value || label}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="max-h-[min(17rem,var(--available-height))] [-webkit-app-region:no-drag]"
      >
        {options.map(({ id, name }) => (
          <SelectItem key={id} value={id} title={id}>
            <span className="truncate">{name || id}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SpeechSettings({
  config,
  playing,
  saving,
  error,
  onSave,
  onCancel,
}: {
  config: SpeechConfig;
  playing: boolean;
  saving: boolean;
  error: string;
  onSave: (draft: SpeechUpdate, preview: boolean) => void;
  onCancel: () => void;
}) {
  const profile = (provider: Provider) =>
    provider === config.provider ? config : config.profiles?.[provider];
  const initial = (provider: Provider, address?: string): Draft => {
    const saved = profile(provider);
    const baseUrl = address ?? saved?.baseUrl ?? providers[provider].baseUrl;
    const same = saved?.baseUrl === endpoint(baseUrl);
    return {
      provider,
      baseUrl,
      revision: config.revision,
      model: same ? saved.model : undefined,
      voice: same ? saved.voice : "",
    };
  };
  const native = nativeProvider();
  const [draft, setDraft] = useState(() =>
    initial(
      systemSpeech(config.provider) ? (native ?? "fish") : config.provider,
    ),
  );
  const [confirmed, setConfirmed] = useState(true);
  const [manual, setManual] = useState(false);
  const { provider, voice, baseUrl, key } = draft;
  const system = systemSpeech(provider);
  const local = localSpeech(provider);
  const required =
    provider === "openai" || provider === "elevenlabs" || provider === "kokoro";
  const saved = profile(provider);
  const same = saved?.baseUrl === endpoint(baseUrl);
  const keepKey = same && saved.hasKey;
  const recent = same ? saved.recent : undefined;
  const voiceName =
    draft.voiceName ?? recent?.find((item) => item.id === voice.trim())?.name;
  const selectVoice = (voice: string) =>
    setDraft({ ...draft, voice, voiceName: undefined });
  const { options, model, origin, refresh, loading } = useSpeechModels(
    draft,
    keepKey,
    confirmed,
  );
  const invalid =
    (required && !voice.trim()) ||
    (options.length > 0 && !model.trim()) ||
    (loading && draft.model === undefined);
  const save = (preview: boolean) => {
    const next: SpeechUpdate = { ...draft, model };
    if (draft.voiceName === undefined) delete next.voiceName;
    onSave(next, preview);
  };
  return (
    <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3">
      <SpeechSelect
        label={t("朗读服务")}
        value={provider}
        options={(Object.keys(providers) as Provider[])
          .filter((id) => !systemSpeech(id) || id === native)
          .map((id) => ({ id, name: providers[id].name() }))}
        onChange={(id) => {
          setConfirmed(true);
          setManual(false);
          setDraft(initial(id as Provider));
        }}
      />
      {!system && (
        <label className="grid gap-1 text-xs">
          {t("API 地址")}
          <Input
            value={baseUrl}
            spellCheck={false}
            placeholder={providers[provider].baseUrl}
            onBlur={() => setConfirmed(true)}
            onChange={(event) => {
              const address = event.target.value;
              if (endpoint(address) === endpoint(baseUrl)) {
                setDraft({ ...draft, baseUrl: address });
              } else {
                setConfirmed(false);
                setManual(false);
                setDraft(initial(provider, address));
              }
            }}
          />
        </label>
      )}
      {!local && (
        <div className="space-y-1">
          <label className="grid gap-1 text-xs">
            API Key
            <Input
              type="password"
              autoComplete="new-password"
              value={key ?? ""}
              placeholder={
                keepKey && key !== ""
                  ? t("已保存，留空保留")
                  : provider === "openai"
                    ? t("本地服务可留空")
                    : "API Key"
              }
              onBlur={() => setConfirmed(true)}
              onChange={(event) => {
                setConfirmed(false);
                setDraft({ ...draft, key: event.target.value || undefined });
              }}
            />
          </label>
          {keepKey && !key && (
            <Button
              variant="link"
              size="xs"
              className="px-0"
              onClick={() =>
                setDraft({ ...draft, key: key === "" ? undefined : "" })
              }
            >
              {key === "" ? t("撤销清除密钥") : t("清除密钥")}
            </Button>
          )}
          {saved?.hasKey && !keepKey && (
            <p className="text-xs text-muted-foreground">
              {t("更改地址后，保存会移除此服务的原密钥。")}
            </p>
          )}
        </div>
      )}
      {options.length > 0 && (
        <div className="grid min-w-0 gap-1 text-xs">
          <div className="flex flex-wrap items-center gap-1">
            {t("朗读模型")}
            <span aria-live="polite" className="text-muted-foreground">
              {origin}
            </span>
            {refresh && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t("刷新模型")}
                title={t("刷新模型")}
                disabled={loading}
                onClick={refresh}
              >
                <RefreshCw
                  className={loading ? "motion-safe:animate-spin" : ""}
                />
              </Button>
            )}
            <Button
              size="xs"
              variant="link"
              className="ml-auto h-5 px-0"
              aria-label={t("手动输入模型名")}
              onClick={() => setManual(!manual)}
            >
              {manual ? t("返回列表") : t("手动输入")}
            </Button>
          </div>
          {manual ? (
            <Input
              aria-label={t("手动输入模型名")}
              value={model}
              spellCheck={false}
              onChange={(event) =>
                setDraft({ ...draft, model: event.target.value })
              }
            />
          ) : (
            <SpeechSelect
              label={t("朗读模型")}
              value={model}
              options={options}
              onChange={(model) => setDraft({ ...draft, model })}
            />
          )}
        </div>
      )}
      <div className="grid gap-1 text-xs">
        {system
          ? t("音色名称（可选）")
          : required
            ? t("音色 ID")
            : t("音色 ID（可选）")}
        <div className="flex gap-1.5">
          <Input
            aria-label={system ? t("音色名称（可选）") : t("音色 ID")}
            autoComplete="off"
            spellCheck={false}
            required={required}
            value={voice}
            placeholder={
              system
                ? t("留空自动选择中英文音色")
                : required
                  ? t("手动输入音色 ID")
                  : t("留空使用默认音色")
            }
            onChange={(event) => selectVoice(event.target.value)}
          />
          {!!recent?.length && (
            <SpeechSelect
              label={t("最近使用")}
              options={recent}
              onChange={selectVoice}
            />
          )}
        </div>
        {voice.trim() && (
          <Input
            aria-label={t("音色备注（可选）")}
            placeholder={t("音色备注（可选）")}
            value={voiceName ?? ""}
            onChange={(event) =>
              setDraft({ ...draft, voiceName: event.target.value })
            }
          />
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {provider === "windows"
          ? t(
              "留空自动选择中英文音色，也可填写已安装的音色全名，如 Microsoft Huihui Desktop。",
            )
          : provider === "macos"
            ? t("使用本机已安装的音色，如 Tingting 或 Samantha，无需密钥。")
            : local
              ? t("请先在本机启动语音服务，文字只发送到本机地址。")
              : t(
                  "密钥保存在本机书库。试听和朗读会向此地址发送文字，可能产生费用。",
                )}
      </p>
      {playing && (
        <p className="text-xs text-muted-foreground">
          {t("保存后，换音色从下一句生效；换服务、地址或模型会停止朗读。")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={invalid}
          onClick={() => save(false)}
        >
          {t("保存")}
        </Button>
        {!playing && (
          <Button size="sm" disabled={invalid} onClick={() => save(true)}>
            {t("保存并试听")}
          </Button>
        )}
      </div>
    </fieldset>
  );
}
