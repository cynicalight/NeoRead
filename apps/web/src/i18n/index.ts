import i18next, { type TFunction } from "i18next";
import { initReactI18next } from "react-i18next";

export type Language = "zh" | "en";

const storageKey = "neoread-language";
const bundles = import.meta.glob<{ default: Record<string, string> }>(
  "./locales/en/*.json",
);

/**
 * Chinese is the source language: the Chinese text is the key, so Chinese
 * needs no bundle and `t("原文")` returns itself. Only English is looked up,
 * and its bundle loads when English is chosen.
 */
void i18next.use(initReactI18next).init({
  lng: "zh",
  fallbackLng: false,
  resources: {},
  keySeparator: false,
  nsSeparator: false,
  returnEmptyString: false,
  interpolation: { escapeValue: false },
  initAsync: false,
});

export const t: TFunction = i18next.t.bind(i18next);

export const currentLanguage = (): Language =>
  i18next.language === "en" ? "en" : "zh";

/** BCP 47 tag for date and number formatting in the active language. */
export const locale = () => (currentLanguage() === "en" ? "en-US" : "zh-CN");

/** The language of the last session, known before settings load from disk. */
export function storedLanguage(): Language {
  try {
    return localStorage.getItem(storageKey) === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

let loaded: Promise<void> | undefined;
function loadEnglish() {
  loaded ??= Promise.all(Object.values(bundles).map((load) => load())).then(
    (modules) => {
      for (const module of modules)
        i18next.addResourceBundle(
          "en",
          "translation",
          module.default,
          true,
          true,
        );
    },
  );
  return loaded;
}

let requested: Language | undefined;
export async function setLanguage(language: Language) {
  requested = language;
  if (language === "en") await loadEnglish();
  // A later call won while English was loading; applying this one would undo it.
  if (requested !== language) return;
  await i18next.changeLanguage(language);
  document.documentElement.lang = language === "en" ? "en" : "zh-CN";
  try {
    localStorage.setItem(storageKey, language);
  } catch {
    // Storage can be unavailable; the saved setting still decides next launch.
  }
}
