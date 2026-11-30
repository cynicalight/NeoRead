import type { ReaderTheme } from "@neoread/core";
import { Slider } from "@neoread/ui/components/slider";

/** Image conversion and text translation run in separate queues. */
export function FormulaSettings({
  theme,
  setTheme,
}: {
  theme: ReaderTheme;
  setTheme: (patch: Partial<ReaderTheme>) => void;
}) {
  const workers = theme.formulaConcurrency ?? 2;
  const label = (value: number) =>
    value === 0 ? "不转换公式与表格" : `同时转换 ${value} 个公式或表格`;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-4 text-sm">
        <h3 className="font-medium">公式与表格转换并发数</h3>
        <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
          {images === 0 ? "关闭" : images}
        </span>
      </div>
      <Slider
        thumbLabel="公式与表格转换并发数"
        thumbAlignment="center"
        min={0}
        max={5}
        step={1}
        value={[images]}
        getAriaValueText={(_, v) => imageLabel(v)}
        onValueChange={(v) => setTheme({ formulaConcurrency: value(v) })}
      />
    </section>
  );
}
