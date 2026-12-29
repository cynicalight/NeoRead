import type { ReaderTheme } from "@neoread/core";
import { api } from "@neoread/api";
import { useEffect } from "react";
import { toast } from "sonner";
import { useReaderStore } from "./store";
import { saveDeadline } from "./save-timeout";

let pending = Promise.resolve();
// Another window may have changed either switch since this one hydrated.
// Send only local changes, including on close.
let savedImages: Pick<ReaderTheme, "formulaOriginal" | "tableOriginal"> | null =
  null;
function settingsSnapshot(theme: ReaderTheme) {
  if (!savedImages) return theme;
  const snapshot = { ...theme };
  if (theme.formulaOriginal === savedImages.formulaOriginal)
    delete snapshot.formulaOriginal;
  if (theme.tableOriginal === savedImages.tableOriginal)
    delete snapshot.tableOriginal;
  return snapshot;
}

/** Keep the last settings change last on disk, including the desktop close flush. */
export function saveReaderSettings(theme: ReaderTheme) {
  // The deadline starts now and also covers waiting for an earlier write, so
  // the close snapshot answers within the desktop close wait.
  const deadline = saveDeadline();
  const previous = pending.catch(() => {});
  pending = deadline
    .run(async (signal) => {
      await previous;
      await api.saveSettings(settingsSnapshot(theme), { signal });
      if (savedImages && !signal.aborted) savedImages = theme;
    })
    .finally(deadline.done);
  return pending;
}

/** Resolves once every queued settings save has been written. */
export const settingsSaved = () => pending.catch(() => {});

export function useSaveReaderSettings(theme: ReaderTheme, ready: boolean) {
  useEffect(() => {
    if (!ready) {
      savedImages = null;
      return;
    }
    savedImages ??= theme;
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
