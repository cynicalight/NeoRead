import { t } from "../i18n";

// The server stores the Chinese source string. Resolve it at display time so a
// language change also applies to persisted failures and preserved translations.
export function translationDetail(message?: string) {
  if (!message) return "";
  const retry = /^自动重试 (\d+) 次后仍失败：(.*)$/.exec(message);
  if (retry?.[2])
    return t("自动重试 {{count}} 次后仍失败：{{reason}}", {
      count: Number(retry[1]),
      reason: t(retry[2]),
    });
  if (message.startsWith("补译后仍未完成："))
    return t("补译后仍未完成：{{reason}}", {
      reason: t(message.slice("补译后仍未完成：".length)),
    });
  if (message.startsWith("翻译已暂停："))
    return t("翻译已暂停：{{reason}}", {
      reason: t(message.slice("翻译已暂停：".length)),
    });
  return t(message);
}
