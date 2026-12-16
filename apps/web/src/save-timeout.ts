import { t } from "./i18n";

/** Shorter than the desktop's 10 s close wait, so the renderer answers first. */
export const saveTimeoutMs = 8000;

/**
 * One deadline shared by a batch of reading-state writes. A request that
 * never settles would otherwise hold every later save in its queue and fail
 * each window close, including after the window is reopened (#124).
 */
export function saveDeadline(ms = saveTimeoutMs) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(t("阅读数据保存超时，请重试。")));
    }, ms);
  });
  expired.catch(() => {});
  return {
    /** Writes started after the deadline fail at once. */
    run: <T>(write: (signal: AbortSignal) => Promise<T>) =>
      Promise.race([write(controller.signal), expired]),
    done: () => clearTimeout(timer),
  };
}
