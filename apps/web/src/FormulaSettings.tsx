import { t } from "./i18n";
import type { ReaderTheme } from "@neoread/core";
import { Slider } from "@neoread/ui/components/slider";
import { Switch } from "@neoread/ui/components/switch";

/** Image conversion and text translation run in separate queues. */
export function FormulaSettings({
  theme,
  setTheme,
}: {
  theme: ReaderTheme;
  setTheme: (patch: Partial<ReaderTheme>) => void;
}) {
  // A 0 saved by older releases meant "off"; the server now runs it as 1.
  const images = Math.max(1, theme.formulaConcurrency ?? 4);
  const text = theme.textTranslationConcurrency ?? 3;
  const imageLabel = (value: number) =>
    t("同时识别 {{count}} 个公式或表格", { count: value });
  const textLabel = (value: number) =>
    t("同时翻译 {{count}} 段正文", { count: value });
  const value = (v: number | readonly number[]) =>
    Array.isArray(v) ? v[0] : v;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-4 text-sm">
        <h3 className="font-medium">{t("同时翻译段数")}</h3>
        <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
          {text}
        </span>
      </div>
      <Slider
        thumbLabel={t("同时翻译段数")}
        thumbAlignment="center"
        min={1}
        max={5}
        step={1}
        value={[text]}
        getAriaValueText={(_, v) => textLabel(v)}
        onValueChange={(v) =>
          setTheme({ textTranslationConcurrency: value(v) })
        }
      />
      <div className="flex items-center justify-between gap-4 pt-2 text-sm">
        <h3 className="font-medium">{t("同时识别公式与表格数")}</h3>
        <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
          {images}
        </span>
      </div>
      <Slider
        thumbLabel={t("同时识别公式与表格数")}
        thumbAlignment="center"
        min={1}
        max={5}
        step={1}
        value={[images]}
        getAriaValueText={(_, v) => imageLabel(v)}
        onValueChange={(v) => setTheme({ formulaConcurrency: value(v) })}
      />
      <div className="flex items-center justify-between gap-4 pt-2 text-sm">
        <span>{t("译文中公式用原图显示")}</span>
        <Switch
          aria-label={t("译文中公式用原图显示")}
          checked={theme.formulaOriginal === true}
          onCheckedChange={(checked) =>
            setTheme({ formulaOriginal: !!checked })
          }
        />
      </div>
      <div className="flex items-center justify-between gap-4 text-sm">
        <span>{t("译文中表格用原图显示")}</span>
        <Switch
          aria-label={t("译文中表格用原图显示")}
          checked={theme.tableOriginal !== false}
          onCheckedChange={(checked) => setTheme({ tableOriginal: !!checked })}
        />
      </div>
    </section>
  );
}
