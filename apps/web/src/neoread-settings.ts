import type { ReaderTheme } from "@neoread/core";
import { api } from "@neoread/api";
import { useEffect } from "react";
import { toast } from "sonner";
import { useReaderStore } from "./store";

let pending = Promise.resolve();
/** Keep the last settings change last on disk, including the desktop close flush. */
export function saveReaderSettings(theme: ReaderTheme) {
  pending = pending
    .catch(() => {})
    .then(async () => {
      await api.saveSettings(theme);
    });
  return pending;
}

/** Resolves once every queued settings save has been written. */
export const settingsSaved = () => pending.catch(() => {});

export function useSaveReaderSettings(theme: ReaderTheme, ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      void saveReaderSettings(theme).catch((e) => toast.error(e.message));
    }, 350);
    return () => clearTimeout(timer);
  }, [theme, ready]);
}

/**
 * The first language decides whether imports translate automatically, so the
 * choice is saved at once rather than after the settings debounce: a parse
 * finishing in between would otherwise read the previous language.
 */
export function choosePrimaryLanguage(primaryLanguage: "zh" | "en") {
  useReaderStore.getState().setTheme({ primaryLanguage });
  void saveReaderSettings(useReaderStore.getState().theme).catch((e) =>
    toast.error(e.message),
  );
}
