import { expect, it, vi } from "vitest";
import { defaultTheme } from "@neoread/core";
import { api } from "@neoread/api";
import { saveReaderSettings } from "./neoread-settings";
import { saveTimeoutMs } from "./save-timeout";

vi.mock("@neoread/api", () => ({ api: { saveSettings: vi.fn() } }));

it("finishes older writes before the final close snapshot and recovers after a failed save", async () => {
  let finish!: () => void;
  vi.mocked(api.saveSettings).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(defaultTheme);
      }),
  );
  const first = saveReaderSettings(defaultTheme);
  await Promise.resolve();
  await Promise.resolve();
  const last = { ...defaultTheme, readerLayout: { navigationWidth: 23 } };
  const closing = saveReaderSettings(last);
  expect(api.saveSettings).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([first, closing]);
  expect(api.saveSettings).toHaveBeenLastCalledWith(last, {
    signal: expect.any(AbortSignal),
  });
  vi.mocked(api.saveSettings).mockRejectedValueOnce(new Error("disk full"));
  await expect(saveReaderSettings(defaultTheme)).rejects.toThrow("disk full");
  await saveReaderSettings(last);
  expect(api.saveSettings).toHaveBeenLastCalledWith(last, {
    signal: expect.any(AbortSignal),
  });
});

it("answers the close snapshot within one deadline behind a stuck write (#124)", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(api.saveSettings)
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue(defaultTheme);
    const stuck = saveReaderSettings(defaultTheme);
    const stuckFailed = expect(stuck).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(saveTimeoutMs / 2);
    const last = { ...defaultTheme, readerLayout: { navigationWidth: 31 } };
    let saved = false;
    const closing = saveReaderSettings(last).then(() => {
      saved = true;
    });
    // The stuck write times out on its own deadline, then the snapshot saves
    // before the closing deadline, without restarting the clock.
    await vi.advanceTimersByTimeAsync(saveTimeoutMs / 2);
    await stuckFailed;
    await closing;
    expect(saved).toBe(true);
    expect(api.saveSettings).toHaveBeenLastCalledWith(last, {
      signal: expect.objectContaining({ aborted: false }),
    });
  } finally {
    vi.useRealTimers();
  }
});
