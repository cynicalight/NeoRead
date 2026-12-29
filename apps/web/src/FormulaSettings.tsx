import { t } from "./i18n";
import type { ReaderTheme } from "@neoread/core";
import { Slider } from "@neoread/ui/components/slider";
import { Switch } from "@neoread/ui/components/switch";

type ThemeSettingProps = {
  theme: ReaderTheme;
  setTheme: (patch: Partial<ReaderTheme>) => void;
};

const sliderValue = (v: number | readonly number[]) =>
  typeof v === "number" ? v : (v[0] ?? 1);

/** Image conversion and text translation run in separate queues. */
export function ConcurrencySettings({ theme, setTheme }: ThemeSettingProps) {
  const controls = [
    {
      key: "formulaConcurrency",
      label: t("同时识别公式与表格数"),
      // Older releases stored 0 for disabled. The server now treats it as 1.
      value: Math.max(1, theme.formulaConcurrency ?? 2),
      describe: (count: number) =>
        t("同时识别 {{count}} 个公式或表格", { count }),
    },
    {
      key: "documentTranslationConcurrency",
      label: t("同时翻译篇数"),
      value: theme.documentTranslationConcurrency ?? 2,
      describe: (count: number) => t("同时翻译 {{count}} 篇文档", { count }),
    },
    {
      key: "textTranslationConcurrency",
      label: t("每篇同时翻译段数"),
      value: theme.textTranslationConcurrency ?? 3,
      describe: (count: number) =>
        t("每篇同时翻译 {{count}} 段正文", { count }),
    },
  ] as const;
  return controls.map(({ key, label, value, describe }) => (
    <div key={key} className="space-y-3">
      <div className="flex items-center justify-between gap-4 text-sm">
        <span>{label}</span>
        <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
          {value}
        </span>
      </div>
      <Slider
        thumbLabel={label}
        thumbAlignment="center"
        min={1}
        max={5}
        step={1}
        value={[value]}
        getAriaValueText={(_, v) => describe(v)}
        onValueChange={(v) => setTheme({ [key]: sliderValue(v) })}
      />
    </div>
  ));
}

/** Whether translated formulas and tables show the original image. */
export function OriginalImageSettings({ theme, setTheme }: ThemeSettingProps) {
  return (
    <>
      <div className="flex items-center justify-between gap-4 text-sm">
        <span>{t("译文中公式用原图显示")}</span>
        <Switch
          aria-label={t("译文中公式用原图显示")}
          checked={theme.formulaOriginal !== false}
          onCheckedChange={(checked) => setTheme({ formulaOriginal: checked })}
        />
      </div>
      <div className="flex items-center justify-between gap-4 text-sm">
        <span>{t("译文中表格用原图显示")}</span>
        <Switch
          aria-label={t("译文中表格用原图显示")}
          checked={theme.tableOriginal !== false}
          onCheckedChange={(checked) => setTheme({ tableOriginal: checked })}
        />
      </div>
    </>
  );
}
