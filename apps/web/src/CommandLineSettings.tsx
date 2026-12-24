import { useEffect, useState } from "react";
import { LoaderCircle, SquareTerminal } from "lucide-react";
import type { CommandLineStatus } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { t } from "./i18n";
import { Trans } from "react-i18next";

/** Puts the bundled `neoread` command on PATH for terminals and coding agents. */
export function CommandLineSettings({ open }: { open: boolean }) {
  const desktop = window.neoreadDesktop;
  const [status, setStatus] = useState<CommandLineStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!open || !desktop?.commandLine) return;
    let active = true;
    desktop.commandLine().then(
      (next) => active && setStatus(next),
      (error: Error) => active && setNotice(error.message),
    );
    return () => {
      active = false;
    };
  }, [open, desktop]);
  if (!desktop?.commandLine || !desktop.setCommandLine) return null;
  const change = async (installed: boolean) => {
    setBusy(true);
    setNotice("");
    try {
      const next = await desktop.setCommandLine!(installed);
      setStatus(next);
      if (installed && desktop.platform === "win32")
        setNotice(t("已加入 PATH，新打开的终端可以运行 neoread。"));
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h3 className="mb-3 text-sm font-medium">{t("命令行工具")}</h3>
      <p className="mb-4 text-xs leading-5 text-muted-foreground">
        <Trans
          i18nKey="在终端运行 <code>neoread</code>，让 Claude Code、Codex 等工具检索、阅读和导入书库中的文档。使用时 NeoRead 需要保持打开。"
          components={{ code: <code /> }}
        />
      </p>
      {status && !status.supported ? (
        <p className="text-xs leading-5 text-muted-foreground">
          <Trans
            i18nKey="开发版不安装命令行工具，可直接运行 <code>{{location}}</code>。"
            values={{ location: status.location }}
            components={{ code: <code className="break-all" /> }}
          />
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3 [-webkit-app-region:no-drag]">
          <Button
            variant="outline"
            disabled={!status || busy || status.conflict}
            onClick={() => void change(!status?.installed)}
          >
            {busy ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" />
            ) : (
              <SquareTerminal />
            )}
            {status?.installed
              ? t("卸载 neoread 命令")
              : t("安装 neoread 命令")}
          </Button>
          {status && (
            <span className="min-w-0 break-all text-xs text-muted-foreground">
              {status.conflict
                ? t("{{location}} 已被其他程序占用", {
                    location: status.location,
                  })
                : status.installed
                  ? t("已安装：{{location}}", { location: status.location })
                  : desktop.platform === "darwin"
                    ? t("将安装到 /usr/local/bin，可能需要输入密码")
                    : t("将加入当前用户的 PATH")}
            </span>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {notice}
        </p>
      )}
    </section>
  );
}
