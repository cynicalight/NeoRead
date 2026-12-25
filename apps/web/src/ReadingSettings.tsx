import { t } from "./i18n";
import { Slider } from "@neoread/ui/components/slider";
import { Switch } from "@neoread/ui/components/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import type { AnnotationToolbarPosition } from "@neoread/core";
import {
  annotationToolbarPosition,
  annotationToolbarPositions,
} from "./annotation-tool";
import { ConcurrencySettings, OriginalImageSettings } from "./FormulaSettings";
import { GPUSettings } from "./GPUSettings";
import { HighlightColorsEditor } from "./HighlightColorsEditor";
import { OCRSettings } from "./OCRSettings";
import { SelectionToolsSetting } from "./SelectionToolsSetting";
import { useReaderStore } from "./store";

const positionLabels: Record<AnnotationToolbarPosition, () => string> = {
  top: () => t("顶部"),
  bottom: () => t("底部"),
  left: () => t("左侧"),
  right: () => t("右侧"),
};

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
          <span id="annotation-toolbar-shown-label">{t("显示标注工具栏")}</span>
          <Switch
            aria-labelledby="annotation-toolbar-shown-label"
            checked={theme.annotationToolbarShown !== false}
            onCheckedChange={(checked) =>
              setTheme({ annotationToolbarShown: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span id="annotation-toolbar-position-label">
            {t("标注工具栏位置")}
          </span>
          <Select
            disabled={theme.annotationToolbarShown === false}
            value={annotationToolbarPosition(theme.annotationToolbarPosition)}
            onValueChange={(value) =>
              value &&
              setTheme({
                annotationToolbarPosition: value,
              })
            }
          >
            <SelectTrigger
              size="sm"
              aria-labelledby="annotation-toolbar-position-label"
              className="settings-select"
            >
              <SelectValue>
                {positionLabels[
                  annotationToolbarPosition(theme.annotationToolbarPosition)
                ]()}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {annotationToolbarPositions.map((position) => (
                <SelectItem key={position} value={position}>
                  {positionLabels[position]()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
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
      <section
        id="settings-reading-interface"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">{t("阅读界面")}</h3>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("朗读模式下显示 PDF 段首耳机")}</span>
          <Switch
            aria-label={t("朗读模式下显示 PDF 段首耳机")}
            checked={theme.showSpeechButtons !== false}
            onCheckedChange={(checked) =>
              setTheme({ showSpeechButtons: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("朗读时跳过公式和特殊符号")}</span>
          <Switch
            aria-label={t("朗读时跳过公式和特殊符号")}
            checked={theme.skipSpeechMath !== false}
            onCheckedChange={(checked) => setTheme({ skipSpeechMath: checked })}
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
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("原文重排显示")}</span>
          <Switch
            aria-label={t("原文重排显示")}
            checked={theme.sourceReflow === true}
            onCheckedChange={(checked) => setTheme({ sourceReflow: checked })}
          />
        </div>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("PDF 同步滚动")}</span>
          <Switch
            aria-label={t("PDF 同步滚动")}
            checked={theme.pdfSyncScrollByDefault !== false}
            onCheckedChange={(checked) =>
              setTheme({ pdfSyncScrollByDefault: checked })
            }
          />
        </div>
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
      </section>
      <section
        id="settings-translation-display"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">
          {t("译文", { context: "settings" })}
        </h3>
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
          <span>
            {t("同步显示原文与译文批注")}
            <span className="block text-xs text-muted-foreground">
              {t("对照阅读时，在另一侧高亮对应的完整句子")}
            </span>
          </span>
          <Switch
            aria-label={t("同步显示原文与译文批注")}
            checked={theme.syncTranslationAnnotations !== false}
            onCheckedChange={(checked) =>
              setTheme({ syncTranslationAnnotations: checked })
            }
          />
        </div>
        <OriginalImageSettings theme={theme} setTheme={setTheme} />
      </section>
      <section
        id="settings-processing"
        className="space-y-4"
        data-settings-block
      >
        <h3 className="text-sm font-medium">{t("文档处理")}</h3>
        <OCRSettings open={open} />
        <GPUSettings open={open} />
        <ConcurrencySettings theme={theme} setTheme={setTheme} />
      </section>
    </>
  );
}
