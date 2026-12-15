import { parseNeoReadLink } from "@neoread/core";
import { toast } from "sonner";
import { t } from "../i18n";
import { openExternalLink } from "../reading-links";
import { openLinkTarget } from "../store";

/**
 * Opens a link from a note: web links in the browser, `neoread://open` in
 * the library. Every other scheme is ignored.
 */
export async function openNoteLink(url: string) {
  if (/^https?:\/\//i.test(url)) {
    openExternalLink(url);
    return;
  }
  const target = parseNeoReadLink(url);
  if (!target) return;
  try {
    if (!(await openLinkTarget({ ...target, fromNote: true })))
      toast.error(t("找不到链接指向的文档"));
  } catch (error) {
    toast.error(error instanceof Error ? error.message : t("打开失败"));
  }
}
