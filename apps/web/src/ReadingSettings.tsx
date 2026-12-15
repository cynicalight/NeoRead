import { t } from "./i18n";
import { Switch } from "@neoread/ui/components/switch";
import { FormulaSettings } from "./FormulaSettings";
import { GPUSettings } from "./GPUSettings";
import { HighlightColorsEditor } from "./HighlightColorsEditor";
import { choosePrimaryLanguage } from "./neoread-settings";
import { OCRSettings } from "./OCRSettings";
import { PrimaryLanguagePicker } from "./PrimaryLanguagePicker";
import { useReaderStore } from "./store";

/** The 阅读 tab of the settings dialog. */
export function ReadingSettings({ open }: { open: boolean }) {
  const { theme, setTheme } = useReaderStore();
  return (
    <>
      <section id="settings-primary-language" data-settings-block>
        <h3 className="text-sm font-medium">{t("首语言")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("与首语言相同的文档不会翻译，也只保留原文和重排。")}
        </p>
        <div className="mt-3">
          <PrimaryLanguagePicker
            value={theme.primaryLanguage === "en" ? "en" : "zh"}
            onChange={choosePrimaryLanguage}
          />
        </div>
      </section>
      <section
        id="settings-reading-interaction"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">{t("阅读交互")}</h3>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("阅读模式仅显示图标")}</span>
          <Switch
            aria-label={t("阅读模式仅显示图标")}
            checked={theme.readingModeIconsOnly !== false}
            onCheckedChange={(checked) =>
              setTheme({ readingModeIconsOnly: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("原文重排显示")}</span>
          <Switch
            aria-label={t("原文重排显示")}
            checked={theme.sourceReflow === true}
            onCheckedChange={(checked) => setTheme({ sourceReflow: checked })}
          />
        </div>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("自动复制选中文字")}</span>
          <Switch
            aria-label={t("自动复制选中文字")}
            checked={theme.autoCopySelection === true}
            onCheckedChange={(checked) =>
              setTheme({ autoCopySelection: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>
            {t("悬停时对照原文和译文")}
            <span className="block text-xs text-muted-foreground">
              {t("悬停时提示另一侧对应的完整句子")}
            </span>
          </span>
          <Switch
            aria-label={t("悬停时对照原文和译文")}
            checked={theme.linkTranslationAnnotations !== false}
            onCheckedChange={(checked) =>
              setTheme({ linkTranslationAnnotations: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("点击段落聚焦")}</span>
          <Switch
            aria-label={t("点击段落聚焦")}
            checked={theme.blockFocus !== false}
            onCheckedChange={(checked) => setTheme({ blockFocus: checked })}
          />
        </div>
      </section>
      <OCRSettings open={open} />
      <GPUSettings open={open} />
      <div id="settings-formula" data-settings-block>
        <FormulaSettings theme={theme} setTheme={setTheme} />
      </div>
      <section id="settings-highlight-colors" data-settings-block>
        <HighlightColorsEditor />
      </section>
    </>
  );
}
