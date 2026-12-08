import { t } from "./i18n";
import { RadioGroup, RadioGroupItem } from "@neoread/ui/components/radio-group";

export const primaryLanguageLabels = {
  zh: "中文",
  en: "English",
} as const;

export type PrimaryLanguage = keyof typeof primaryLanguageLabels;

export const primaryLanguages = ["zh", "en"] as const;

/** The one-of-two choice of the reader's first language, shared by the first-run dialog and settings. */
export function PrimaryLanguagePicker({
  value,
  onChange,
}: {
  value: PrimaryLanguage;
  onChange: (value: PrimaryLanguage) => void;
}) {
  return (
    <RadioGroup
      aria-label={t("首语言")}
      value={value}
      className="grid-cols-2"
      onValueChange={(next) => {
        if (next === "zh" || next === "en") onChange(next);
      }}
    >
      {primaryLanguages.map((code) => (
        <label key={code} className="flex items-center gap-2 text-sm">
          <RadioGroupItem value={code} />
          {primaryLanguageLabels[code]}
        </label>
      ))}
    </RadioGroup>
  );
}
