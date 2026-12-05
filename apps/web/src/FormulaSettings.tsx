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
  const imageLabel = (value: number) => `同时转换 ${value} 个公式或表格`;
  const textLabel = (value: number) => `同时翻译 ${value} 段正文`;
  const value = (v: number | readonly number[]) =>
    Array.isArray(v) ? v[0] : v;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-4 text-sm">
        <h3 className="font-medium">文本翻译并发数</h3>
        <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
          {text}
        </span>
      </div>
      <Slider
        thumbLabel="文本翻译并发数"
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
        <h3 className="font-medium">公式与表格转换并发数</h3>
        <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
          {images}
        </span>
      </div>
      <Slider
        thumbLabel="公式与表格转换并发数"
        thumbAlignment="center"
        min={1}
        max={5}
        step={1}
        value={[images]}
        getAriaValueText={(_, v) => imageLabel(v)}
        onValueChange={(v) => setTheme({ formulaConcurrency: value(v) })}
      />
      <div className="flex items-center justify-between gap-4 pt-2 text-sm">
        <span>译文公式显示原图</span>
        <Switch
          aria-label="译文公式显示原图"
          checked={theme.formulaOriginal === true}
          onCheckedChange={(checked) => setTheme({ formulaOriginal: !!checked })}
        />
      </div>
      <div className="flex items-center justify-between gap-4 text-sm">
        <span>译文表格显示原图</span>
        <Switch
          aria-label="译文表格显示原图"
          checked={theme.tableOriginal !== false}
          onCheckedChange={(checked) => setTheme({ tableOriginal: !!checked })}
        />
      </div>
    </section>
  );
}
