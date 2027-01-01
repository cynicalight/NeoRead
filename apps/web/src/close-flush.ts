import { saveReaderSettings } from "./neoread-settings";
import { flushProgress } from "./progress";
import {
  flushPaperNotes,
  hasPendingPaperNotes,
  hasPaperNoteConflicts,
  onPaperNoteConflict,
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
  // Only the current close may run the final flush or consume a save warning.
  let interrupt: (() => void) | undefined;
  const flushForClose = async (request: () => void) => {
    if (hasPaperNoteConflicts()) return { noteConflict: true };
    const results = await Promise.allSettled([
      flushProgress(),
      flushPaperNotes(),
      saveReaderSettings(useReaderStore.getState().theme),
    ]);
    if (interrupt !== request) return;
    // A revision conflict keeps a recoverable draft. Never acknowledge a close
    // or library switch as safe until the user has resolved it.
    if (hasPaperNoteConflicts()) return { noteConflict: true };
    const failed = [results[0], results[2]].find(
      (result) => result.status === "rejected",
    );
    if (failed?.status === "rejected") throw failed.reason;
    // Editing can continue while progress/settings requests are in flight.
    await flushPaperNotes().catch(() => {});
    if (interrupt !== request) return;
    if (hasPaperNoteConflicts()) return { noteConflict: true };
    if (takePaperNoteSaveWarning()) return { noteSaveDiscarded: true };
  };
  // One listener per installation, even if a timed-out close is cancelled
  // and retried while its original requests are still pending.
  const removeConflict =
    window.neoreadDesktop && onPaperNoteConflict(() => interrupt?.());
  const removeClose = window.neoreadDesktop?.onBeforeClose(async () => {
    let notify!: () => void;
    const conflict = new Promise<{ noteConflict: true }>((resolve) => {
      notify = () => resolve({ noteConflict: true });
    });
    interrupt = notify;
    try {
      return await Promise.race([flushForClose(notify), conflict]);
    } finally {
      if (interrupt === notify) interrupt = undefined;
    }
  }, hasPaperNoteConflicts);
  return () => {
    interrupt = undefined;
    removeConflict?.();
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", visibility);
    if (browser) window.removeEventListener("beforeunload", beforeUnload);
    removeClose?.();
  };
}
