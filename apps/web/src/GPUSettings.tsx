import { t } from "./i18n";
import { useEffect, useState } from "react";
import { Switch } from "@neoread/ui/components/switch";
import { refreshGPU, setGPUAcceleration, useGPUStore } from "./gpu";

/**
 * GPU acceleration for PDF parsing; notifications deep-link here. Hidden on
 * Linux, where parsing always runs on CPU.
 */
export function GPUSettings({ open }: { open: boolean }) {
  const status = useGPUStore((s) => s.status);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) void refreshGPU(true);
  }, [open]);
  if (status?.reason === "platform") return null;
  const unsupported = status?.supported === false;
  return (
    <div id="settings-gpu" data-settings-block>
      <section className="flex items-center justify-between gap-4 text-sm">
        <span>
          {t("GPU 加速")}
          <span className="block text-xs text-muted-foreground">
            {unsupported
              ? t("您没有独立显卡，不支持开启")
              : t("用于 PDF 解析，显卡无响应时自动改用 CPU")}
          </span>
        </span>
        <Switch
          aria-label={t("GPU 加速")}
          checked={status?.enabled === true}
          disabled={!status?.supported || busy}
          onCheckedChange={(checked) => {
            setBusy(true);
            void setGPUAcceleration(checked).finally(() => setBusy(false));
          }}
        />
      </section>
    </div>
  );
}
