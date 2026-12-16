/** The two first languages; each label is written in its own language. */
export const primaryLanguageLabels = {
  zh: "中文",
  en: "English",
} as const;

export type PrimaryLanguage = keyof typeof primaryLanguageLabels;

export const primaryLanguages = ["zh", "en"] as const;
