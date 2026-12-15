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
import { Slider } from "@neoread/ui/components/slider";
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
import { SelectionToolsSetting } from "./SelectionToolsSetting";
import {
  primaryLibraryMode,
  updateLibraryPreferences,
  useReaderStore,
} from "./store";

function BrandColorSetting({
  theme,
  setTheme,
}: {
  theme: ReaderTheme;
  setTheme: (patch: Partial<ReaderTheme>) => void;
}) {
  const { mode, defaultColor, customColor } = themeBrandColor(
    useResolvedTheme(theme),
  );
  return (
    <div className="mt-3 flex items-center justify-between gap-3">
      <label htmlFor="brand-color" className="text-sm font-medium">
        {t("主题色")}
      </label>
      <div className="flex items-center gap-2">
        {customColor && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("恢复默认主题色")}
            title={t("恢复默认主题色")}
            onClick={() => {
              const brandColors = Object.fromEntries(
                Object.entries(theme.brandColors ?? {}).filter(
                  ([key]) => key !== mode,
                ),
              );
              setTheme({ brandColors });
            }}
          >
            <RotateCcw />
          </Button>
        )}
        <Input
          key={mode}
          id="brand-color"
          type="color"
          value={customColor ?? defaultColor}
          className="h-8 w-9 cursor-pointer p-[3px]"
          onChange={(event) => {
            const color = event.currentTarget.value;
            if (validBrandColor(color))
              setTheme({
                brandColors: { ...theme.brandColors, [mode]: color },
              });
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
      <section id="settings-primary-mode" data-settings-block>
        <div className="flex items-center justify-between gap-3">
          <h3
            id="primary-library-label"
            className="shrink-0 text-sm font-medium"
          >
            {t("主要模式")}
          </h3>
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
      </section>
      <section id="settings-appearance" data-settings-block>
        <AppearancePicker theme={theme} setTheme={setTheme} layout="settings" />
        <BrandColorSetting theme={theme} setTheme={setTheme} />
      </section>
      <section
        id="settings-display-toggles"
        className="space-y-3"
        data-settings-block
      >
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
        id="settings-annotation"
        className="space-y-3"
        data-settings-block
      >
        <div className="flex items-center justify-between gap-3 text-sm">
          <div>
            <span id="selection-toolbar-context-label">
              {t("右键弹出高亮浮窗")}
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
        <SelectionToolsSetting theme={theme} setTheme={setTheme} />
        <div className="flex items-center justify-between gap-3 text-sm">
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
      </section>
      <section id="settings-table-columns" data-settings-block>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">
            {t("表格显示列")}
          </legend>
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
      </section>
    </>
  );
}
