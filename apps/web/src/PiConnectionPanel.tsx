import { t } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  ChevronLeft,
  CircleCheck,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import { loadModelCatalog, resetKimiCatalog } from "./model-catalog";
import { copyText } from "./chat/clipboard";
import { CopyButton } from "./CopyButton";
import { ProviderIcon, providerLabel } from "./ProviderIdentity";
import { openExternalLink } from "./reading-links";

type Phase =
  | "idle"
  | "starting"
  | "authorizing"
  | "exchanging"
  | "cancelled"
  | "disconnecting"
  | "disconnected"
  | "failed";

const progress = () =>
  ({
    starting: [t("正在打开浏览器"), t("准备账号登录")],
    authorizing: [
      t("请在浏览器中完成授权"),
      t("授权完成后会自动连接，无需回到这里操作"),
    ],
    exchanging: [t("正在完成连接"), t("已收到授权，正在保存登录状态")],
  }) as const;

// The opener's own error may contain the authorization URL.
const openFailed = () => t("无法打开浏览器，请复制下方链接");

/**
 * Account login for a built-in Pi provider. A disconnected provider starts
 * the browser login on entry; the SDK receives the authorization from the
 * browser itself, so the panel only reports progress and closes on success.
 */
export function PiConnectionPanel({
  provider,
  connected,
  autoConnect,
  onBack,
  onChange,
}: {
  provider: string;
  connected: boolean;
  /** Start the browser login once when the panel opens. */
  autoConnect: boolean;
  onBack: () => void;
  onChange: () => void;
}) {
  const label = providerLabel(provider);
  const [phase, setPhase] = useState<Phase>("idle");
  const [refreshing, setRefreshing] = useState(false);
  const [modelCount, setModelCount] = useState<number>();
  const [error, setError] = useState("");
  const [upstreamError, setUpstreamError] = useState<{
    status?: number;
    body?: string;
  } | null>(null);
  const [authURL, setAuthURL] = useState("");
  const [deviceCode, setDeviceCode] = useState("");
  const active = useRef<AbortController | null>(null);
  const autoStart = useRef(false);
  const latest = useRef({ onBack, onChange });
  latest.current = { onBack, onChange };

  const refreshModels = async () => {
    const controller = new AbortController();
    active.current = controller;
    setRefreshing(true);
    setError("");
    setUpstreamError(null);
    setModelCount(undefined);
    try {
      const models = await loadModelCatalog(
        "kimi",
        controller.signal,
        false,
        false,
        true,
      );
      if (!controller.signal.aborted) setModelCount(models.length);
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : t("连接失败"));
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setRefreshing(false);
      }
    }
  };

  const connect = async () => {
    active.current?.abort();
    const operation = new AbortController();
    active.current = operation;
    // Events from a cancelled, replaced or unmounted attempt are ignored.
    const current = () =>
      active.current === operation && !operation.signal.aborted;
    let opened = "";
    setModelCount(undefined);
    setPhase("starting");
    setError("");
    setUpstreamError(null);
    setAuthURL("");
    setDeviceCode("");
    try {
      await api.connectPiProvider(provider, operation.signal, (event) => {
        if (!current()) return;
        if (event.type === "progress") {
          setPhase(event.phase);
          return;
        }
        setAuthURL(event.url);
        setDeviceCode(event.code ?? "");
        setPhase((phase) => (phase === "starting" ? "authorizing" : phase));
        if (event.url !== opened) {
          opened = event.url;
          openExternalLink(event.url, openFailed());
        }
      });
      if (!current()) return;
      active.current = null;
      if (provider === "kimi") resetKimiCatalog();
      // The deck re-checks the provider before it can be selected.
      latest.current.onChange();
      latest.current.onBack();
    } catch (e) {
      if (!current()) return;
      active.current = null;
      setAuthURL("");
      setDeviceCode("");
      setError(e instanceof Error ? e.message : t("连接失败"));
      if (e instanceof Error) {
        const status =
          "upstreamStatus" in e &&
          typeof e.upstreamStatus === "number" &&
          Number.isInteger(e.upstreamStatus) &&
          e.upstreamStatus >= 400 &&
          e.upstreamStatus <= 599
            ? e.upstreamStatus
            : undefined;
        const body =
          "upstreamErrorBody" in e && typeof e.upstreamErrorBody === "string"
            ? e.upstreamErrorBody
            : undefined;
        if (status !== undefined || body !== undefined)
          setUpstreamError({ status, body });
      }
      setPhase("failed");
    }
  };

  const cancel = () => {
    const operation = active.current;
    active.current = null;
    operation?.abort();
    setAuthURL("");
    setDeviceCode("");
    setPhase("cancelled");
  };

  const disconnect = async () => {
    setPhase("disconnecting");
    setError("");
    setUpstreamError(null);
    try {
      await api.disconnectPiProvider(provider);
      setPhase("disconnected");
      if (provider === "kimi") resetKimiCatalog();
      setModelCount(undefined);
      latest.current.onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("断开失败"));
      setPhase("idle");
    }
  };

  useEffect(() => {
    // Deferred so StrictMode's mount, unmount, mount starts a single login.
    const timer =
      autoConnect && !autoStart.current
        ? window.setTimeout(() => {
            autoStart.current = true;
            void connect();
          })
        : undefined;
    return () => window.clearTimeout(timer);
    // `key` remounts for another provider; late detection can enable login.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoConnect]);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  const pending =
    phase === "starting" || phase === "authorizing" || phase === "exchanging";
  const linked =
    phase === "disconnecting" ||
    (connected && phase !== "disconnected" && !pending);

  return (
    <div>
      <div className="flex items-center gap-2 border-b px-3 py-3">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("返回 Agent 设置")}
          onClick={onBack}
        >
          <ChevronLeft />
        </Button>
        <ProviderIcon provider={provider} size={24} />
        <h3 className="min-w-0 truncate text-sm font-medium">{label}</h3>
        <span className="ml-auto pr-2 text-xs text-muted-foreground">
          {linked ? t("已连接") : t("未连接")}
        </span>
      </div>
      <div className="space-y-4 p-5">
        {pending ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-start gap-3 rounded-xl bg-muted/50 p-4"
          >
            <LoaderCircle
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:[animation-duration:3s]"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-medium">{progress()[phase][0]}</p>
              <p className="text-xs text-muted-foreground">
                {progress()[phase][1]}
              </p>
              {deviceCode && phase === "authorizing" && (
                <p className="pt-1 text-sm">
                  {t("设备验证码")}{" "}
                  <code className="rounded bg-background px-1.5 py-0.5 font-mono tracking-wider select-all">
                    {deviceCode}
                  </code>
                </p>
              )}
              {authURL && phase === "authorizing" && (
                <div aria-live="off" className="space-y-1.5 pt-2">
                  <p className="text-xs text-muted-foreground">
                    {t("浏览器没有打开？复制链接到任意浏览器中继续")}
                  </p>
                  <div className="flex min-w-0 items-center gap-2">
                    <p
                      title={authURL}
                      className="min-w-0 flex-1 truncate rounded-md border bg-background px-2 py-1.5 font-mono text-xs select-all"
                    >
                      {authURL}
                    </p>
                    <CopyButton
                      label={t("复制授权链接")}
                      size="icon-sm"
                      variant="outline"
                      onCopy={() => copyText(authURL)}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : linked ? (
          <p className="flex items-center gap-2 text-sm">
            <CircleCheck className="size-4 text-muted-foreground" />
            {t("已使用 {{label}} 账号登录", { label })}
          </p>
        ) : phase === "failed" ? null : (
          <p className="text-sm text-muted-foreground">
            {phase === "cancelled"
              ? t("已取消登录")
              : t("使用 {{label}} 账号登录后即可使用", { label })}
          </p>
        )}
        {error && (
          <div role="alert" className="min-w-0 space-y-2">
            <p className="flex items-start gap-2 text-sm text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
            {upstreamError && (
              <div className="min-w-0 space-y-2 rounded-lg border bg-muted/50 p-3 text-xs">
                {upstreamError.status !== undefined && (
                  <p className="font-medium text-muted-foreground">
                    HTTP {upstreamError.status}
                  </p>
                )}
                {upstreamError.body && (
                  <pre className="max-h-64 overflow-auto font-mono whitespace-pre-wrap break-all select-text">
                    {upstreamError.body}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}
        {modelCount !== undefined && (
          <p role="status" className="text-sm text-muted-foreground">
            {modelCount
              ? t("模型列表：{{count}} 个模型", { count: modelCount })
              : t("暂无可用模型")}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {pending ? (
            <>
              {authURL && phase === "authorizing" && (
                <Button
                  variant="outline"
                  onClick={() => openExternalLink(authURL, openFailed())}
                >
                  {t("重新打开授权页面")}
                </Button>
              )}
              <Button variant="ghost" onClick={cancel}>
                {t("取消")}
              </Button>
            </>
          ) : linked ? (
            <>
              {provider === "kimi" && (
                <Button
                  variant="outline"
                  disabled={refreshing || phase === "disconnecting"}
                  onClick={() => void refreshModels()}
                >
                  {refreshing ? t("加载模型…") : t("重新拉取模型列表")}
                </Button>
              )}
              <Button
                variant="outline"
                disabled={refreshing || phase === "disconnecting"}
                onClick={() => void connect()}
              >
                {t("重新登录")}
              </Button>
              <Button
                variant="destructive-ghost"
                disabled={refreshing || phase === "disconnecting"}
                onClick={() => void disconnect()}
              >
                {phase === "disconnecting" ? t("正在断开") : t("断开连接")}
              </Button>
            </>
          ) : (
            <Button onClick={() => void connect()}>
              {phase === "failed" || phase === "cancelled"
                ? t("重新登录")
                : t("使用 {{label}} 账号登录", { label })}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
