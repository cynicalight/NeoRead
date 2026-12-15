import { t } from "./i18n";
import { Slider } from "@neoread/ui/components/slider";
import { Switch } from "@neoread/ui/components/switch";
import { FormulaSettings } from "./FormulaSettings";
import { GPUSettings } from "./GPUSettings";
import { HighlightColorsEditor } from "./HighlightColorsEditor";
import { choosePrimaryLanguage } from "./neoread-settings";
import { OCRSettings } from "./OCRSettings";
import { PrimaryLanguagePicker } from "./PrimaryLanguagePicker";
import { SelectionToolsSetting } from "./SelectionToolsSetting";
import { useReaderStore } from "./store";

/** The 阅读 tab of the settings dialog. */
export function ReadingSettings({ open }: { open: boolean }) {
  const { theme, setTheme } = useReaderStore();
  return (
    <>
      <section
        id="settings-annotation"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">{t("划词与批注")}</h3>
        <SelectionToolsSetting theme={theme} setTheme={setTheme} />
        <div className="flex items-center justify-between gap-4 text-sm">
          <div>
            <span id="selection-toolbar-context-label">
              {t("右键弹出划词浮窗")}
            </span>
            <p
              id="selection-toolbar-context-description"
              className="text-xs text-muted-foreground"
            >
              {t("关闭时选中文字即弹出；开启后选中文字再右键才弹出。")}
            </p>
          </div>
          <Switch
            aria-labelledby="selection-toolbar-context-label"
            aria-describedby="selection-toolbar-context-description"
            checked={theme.selectionToolbarOnContextMenu === true}
            onCheckedChange={(checked) =>
              setTheme({ selectionToolbarOnContextMenu: checked })
            }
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
          <span id="always-annotation-cards-label">
            {t("始终显示批注浮窗")}
          </span>
          <Switch
            aria-labelledby="always-annotation-cards-label"
            checked={theme.alwaysShowAnnotationCards !== false}
            onCheckedChange={(checked) =>
              setTheme({ alwaysShowAnnotationCards: checked })
            }
          />
        </div>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4 text-sm">
            <span>{t("批注浮窗透明度")}</span>
            <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
              {Math.round((theme.annotationCardOpacity ?? 0.8) * 100)}%
            </span>
          </div>
          <Slider
            thumbLabel={t("批注浮窗透明度")}
            thumbAlignment="center"
            min={20}
            max={100}
            step={5}
            value={[Math.round((theme.annotationCardOpacity ?? 0.8) * 100)]}
            onValueChange={(value) => {
              const next = typeof value === "number" ? value : (value[0] ?? 80);
              setTheme({ annotationCardOpacity: next / 100 });
            }}
          />
        </div>
      </section>
      <section id="settings-highlight-colors" data-settings-block>
        <HighlightColorsEditor />
      </section>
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
    </>
  );
}
