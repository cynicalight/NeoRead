import type { DocumentLocation } from "@neoread/core";
import { t } from "./i18n";

/**
 * Where a note or search hit sits, for display. The core `locationLabel` stays
 * Chinese because it also feeds model prompts.
 */
export function locationText(location?: DocumentLocation): string {
  if (!location) return t("尚未开始");
  return location.type === "pdf"
    ? t("第 {{page}} 页", { page: location.page })
    : t("章节进度 {{percent}}%", {
        percent: Math.round((location.progression ?? 0) * 100),
      });
}
