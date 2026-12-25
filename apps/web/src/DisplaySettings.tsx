import { t } from "./i18n";
import { RotateCcw } from "lucide-react";
import {
  validBrandColor,
  type LibraryMode,
  type ReaderTheme,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import { Input } from "@neoread/ui/components/input";
import { Switch } from "@neoread/ui/components/switch";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import { toast } from "sonner";
import { AppearancePicker } from "./AppearancePicker";
import { themeBrandColor, useResolvedTheme } from "./appearance";
import { libraryModes } from "./LibraryModeSwitcher";
import { savePaperPreferences } from "./papers/actions";
import {
  columnOrder,
  showColumn,
  tableColumnLabel,
  visibleColumns,
} from "./papers/columns";
import { choosePrimaryLanguage } from "./neoread-settings";
import { primaryLanguageLabels, primaryLanguages } from "./primary-language";
import {
  libraryMode,
  primaryLibraryMode,
  updateLibraryPreferences,
  useReaderStore,
} from "./store";

function ThemeColorSetting({
  theme,
  setTheme,
  field,
}: {
  theme: ReaderTheme;
  setTheme: (patch: Partial<ReaderTheme>) => void;
  field: "brandColors" | "hoverColors";
}) {
  const { mode, defaultColor, customColor, hoverColor } = themeBrandColor(
    useResolvedTheme(theme),
  );
  const hover = field === "hoverColors";
  const id = hover ? "reader-hover-color" : "brand-color";
  const reset = hover ? t("恢复默认阅读悬停高亮色") : t("恢复默认主题色");
  const color = hover ? hoverColor : customColor;
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-sm">
        {hover ? t("阅读悬停高亮色") : t("主题色")}
      </label>
      <div className="flex items-center gap-2">
        {color && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={reset}
            title={reset}
            className="pointer-coarse:size-11"
            onClick={() => {
              const colors = Object.fromEntries(
                Object.entries(theme[field] ?? {}).filter(
                  ([key]) => key !== mode,
                ),
              );
              setTheme({ [field]: colors });
            }}
          >
            <RotateCcw />
          </Button>
        )}
        <Input
          key={mode}
          id={id}
          type="color"
          value={color ?? customColor ?? defaultColor}
          className="h-8 w-9 cursor-pointer p-[3px] pointer-coarse:size-11"
          onChange={(event) => {
            const next = event.currentTarget.value;
            if (validBrandColor(next))
              setTheme({ [field]: { ...theme[field], [mode]: next } });
          }}
        />
      </div>
    </div>
  );
}

const libraryModeOrder: LibraryMode[] = ["papers", "books"];

const showError = (error: unknown) =>
  toast.error(error instanceof Error ? error.message : String(error));

/** The 显示 tab of the settings dialog. */
export function DisplaySettings() {
  const { theme, setTheme, libraryPreferences } = useReaderStore();
  const paperPreferences =
    useReaderStore((s) => s.libraryPreferences.papers) || {};
  return (
    <>
      <section
        id="settings-appearance"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">{t("外观")}</h3>
        <AppearancePicker theme={theme} setTheme={setTheme} layout="settings" />
        <ThemeColorSetting
          field="brandColors"
          theme={theme}
          setTheme={setTheme}
        />
        <ThemeColorSetting
          field="hoverColors"
          theme={theme}
          setTheme={setTheme}
        />
        <div className="flex items-center justify-between gap-3 text-sm">
          <span id="motion-label">{t("动态效果")}</span>
          <Switch
            id="motion-enabled"
            aria-labelledby="motion-label"
            checked={theme.reducedMotion !== true}
            onCheckedChange={(enabled) => setTheme({ reducedMotion: !enabled })}
          />
        </div>
      </section>
      <section
        id="settings-primary-language"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">{t("语言")}</h3>
        <div className="flex items-center justify-between gap-3 text-sm">
          <div className="min-w-0">
            <span id="primary-language-label">{t("首语言")}</span>
            <p
              id="primary-language-description"
              className="text-xs text-muted-foreground"
            >
              {t(
                "界面也使用首语言显示。与首语言相同的文档不会翻译，也只保留原文和重排。",
              )}
            </p>
          </div>
          <Tabs
            className="shrink-0"
            value={theme.primaryLanguage === "en" ? "en" : "zh"}
            onValueChange={(value: unknown) => {
              if (value === "zh" || value === "en")
                choosePrimaryLanguage(value);
            }}
          >
            <TabsList
              aria-labelledby="primary-language-label"
              aria-describedby="primary-language-description"
            >
              {primaryLanguages.map((code) => (
                <TabsTrigger key={code} value={code}>
                  {primaryLanguageLabels[code]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </section>
      <section
        id="settings-library-display"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">
          {t("书库", { context: "settings" })}
        </h3>
        <div className="flex items-center justify-between gap-3 text-sm">
          <span id="primary-library-label" className="shrink-0">
            {t("主要模式")}
          </span>
          <Tabs
            className="min-w-0"
            value={primaryLibraryMode(libraryPreferences)}
            onValueChange={(value: unknown) => {
              if (value !== "papers" && value !== "books") return;
              void updateLibraryPreferences({ primaryMode: value }).catch(
                showError,
              );
            }}
          >
            <TabsList
              aria-labelledby="primary-library-label"
              className="w-full"
            >
              {libraryModeOrder.map((mode) => (
                <TabsTrigger key={mode} value={mode}>
                  {libraryModes[mode].label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <div className="flex items-center justify-between gap-3 text-sm">
          <div>
            <label id="bilingual-titles-label" htmlFor="bilingual-titles">
              {t("双语标题")}
            </label>
            <p
              id="bilingual-titles-description"
              className="text-xs text-muted-foreground"
            >
              {t("在原标题下显示已有译名，不会自动翻译。")}
            </p>
          </div>
          <Switch
            id="bilingual-titles"
            aria-labelledby="bilingual-titles-label"
            aria-describedby="bilingual-titles-description"
            checked={libraryPreferences.showBilingualTitles === true}
            onCheckedChange={(checked) =>
              void updateLibraryPreferences({
                showBilingualTitles: checked,
              }).catch(showError)
            }
          />
        </div>
        <div className="flex items-center justify-between gap-3 text-sm">
          <span id="authors-label">{t("显示作者名称")}</span>
          <Switch
            aria-labelledby="authors-label"
            checked={paperPreferences.showAuthors !== false}
            onCheckedChange={(checked) =>
              void savePaperPreferences((prefs) => ({
                ...prefs,
                showAuthors: checked,
              }))
            }
          />
        </div>
        {libraryMode(libraryPreferences) === "papers" && (
          <fieldset>
            <legend className="mb-2 text-sm">{t("表格显示列")}</legend>
            <div className="grid grid-cols-4 gap-x-4 gap-y-3">
              {columnOrder(paperPreferences).map((column) => (
                <label
                  key={column}
                  htmlFor={`paper-column-${column}`}
                  className="flex min-w-0 items-center gap-2 text-sm"
                >
                  <Checkbox
                    id={`paper-column-${column}`}
                    checked={visibleColumns(paperPreferences).includes(column)}
                    onCheckedChange={(checked) =>
                      void savePaperPreferences((prefs) =>
                        showColumn(prefs, column, checked),
                      )
                    }
                  />
                  <span className="truncate">{tableColumnLabel(column)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </section>
    </>
  );
}
