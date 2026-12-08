import type { ReaderTheme } from "@neoread/core";
import { Slider } from "@neoread/ui/components/slider";
import { t } from "../i18n";

export function AutoTranslationSettings({
  theme,
  setTheme,
}: {
  theme: ReaderTheme;
  setTheme: (patch: Partial<ReaderTheme>) => void;
}) {
  const limit = theme.autoTranslateMaxPages ?? 0;
  // The count sits in its own badge, so split the sentence around it.
  const [before, after] = t("超过 {{limit}} 页的论文不自动翻译", {
    limit: "\0",
  }).split("\0");
  return (
    <div className="mt-5 space-y-3 text-sm">
      <h4 className="font-medium">{t("自动翻译")}</h4>
      <p>
        {limit === 0 ? (
          t("不自动翻译")
        ) : (
          <>
            {before}
            <span className="rounded bg-muted px-2 py-0.5 tabular-nums">
              {limit}
            </span>
            {after}
          </>
        )}
      </p>
      <Slider
        thumbLabel={t("自动翻译页数上限")}
        // Position directly from the value before the settings panel has measurable dimensions.
        thumbAlignment="center"
        min={0}
        max={150}
        step={10}
        value={[limit]}
        getAriaValueText={(_, value) =>
          value === 0
            ? t("不自动翻译")
            : t("超过 {{limit}} 页的论文不自动翻译", { limit: value })
        }
        onValueChange={(value) =>
          setTheme({
            autoTranslateMaxPages: Array.isArray(value) ? value[0] : value,
          })
        }
      />
    </div>
  );
}
