import { t } from "./i18n";
import { useState } from "react";
import { api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";

export function PaperTitleTranslationSettings() {
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");

  const start = async () => {
    if (running) return;
    setRunning(true);
    setMessage("");
    try {
      const { translated, failed } = await api.backfillPaperTitles();
      setMessage(
        translated
          ? failed
            ? t("已补译 {{translated}} 篇，{{failed}} 篇失败，可重试。", {
                translated,
                failed,
              })
            : t("已补译 {{translated}} 篇。", { translated })
          : failed
            ? t("没有新增译名，{{failed}} 篇失败，可重试。", { failed })
            : t("没有新增译名。"),
      );
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <h3 className="text-sm font-medium">{t("补译论文标题")}</h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("为还没有中文标题的论文补上译名，已有的不变。")}
          </p>
        </div>
        <Button
          variant="outline"
          className="shrink-0"
          disabled={running}
          onClick={() => void start()}
        >
          {running ? t("正在补译…") : t("开始补译")}
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {message}
      </p>
    </div>
  );
}
