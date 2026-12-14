import { saveReaderSettings } from "./neoread-settings";
import { flushProgress } from "./progress";
import {
  flushPaperNotes,
  hasPendingPaperNotes,
  takePaperNoteSaveWarning,
} from "./paper-note-state";
import { useReaderStore } from "./store";

/** Save reading state when the window closes. Installed outside React so a crashed UI still answers the desktop close request. */
export function installCloseFlush() {
  const flush = () => {
    void flushProgress().catch(() => {});
    void flushPaperNotes().catch(() => {});
  };
  const visibility = () => {
    if (document.visibilityState === "hidden") flush();
  };
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (!hasPendingPaperNotes()) return;
    event.preventDefault();
    event.returnValue = "";
  };
  // Electron already offers Return / Exit when its awaited flush fails.
  const browser = !window.neoreadDesktop;
  if (browser) window.addEventListener("beforeunload", beforeUnload);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", visibility);
  const removeClose = window.neoreadDesktop?.onBeforeClose(async () => {
    const results = await Promise.allSettled([
      flushProgress(),
      flushPaperNotes(),
      saveReaderSettings(useReaderStore.getState().theme),
    ]);
    // Give pending paper notes a second chance after the other writes finish.
    const failed = [results[0], results[2]].find(
      (result) => result.status === "rejected",
    );
    if (failed?.status === "rejected") throw failed.reason;
    // Retry a retained draft. A failed initial read leaves nothing to retry.
    let noteFailure = hasPendingPaperNotes() ? undefined : results[1];
    // Editing can continue while progress/settings requests are in flight.
    try {
      await flushPaperNotes();
    } catch (error) {
      // A retained draft can still be recovered by returning to the editor.
      if (hasPendingPaperNotes()) throw error;
      noteFailure = { status: "rejected", reason: error };
    }
    if (takePaperNoteSaveWarning()) return { noteSaveDiscarded: true };
    if (noteFailure?.status === "rejected") throw noteFailure.reason;
  });
  return () => {
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", visibility);
    if (browser) window.removeEventListener("beforeunload", beforeUnload);
    removeClose?.();
  };
}
