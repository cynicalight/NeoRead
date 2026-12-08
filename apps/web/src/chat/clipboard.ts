import { toast } from "sonner";
import { t } from "../i18n";
export async function copyText(text: string, successMessage?: string) {
  try {
    if (window.neoreadDesktop?.writeClipboardText)
      await window.neoreadDesktop.writeClipboardText(text);
    else await navigator.clipboard.writeText(text);
    if (successMessage)
      toast.success(successMessage, { id: "neoread-clipboard" });
    return true;
  } catch {
    toast.error(t("复制失败，请选择文字后复制。"), { id: "neoread-clipboard" });
    return false;
  }
}
/**
 * Resolves false after reporting a failure; success is shown by the caller's
 * button. `ready` holds work that must finish before the image exists, such as
 * converting an SVG, without moving the clipboard write out of the click.
 */
export async function copyImage(
  url: string,
  text: string,
  ready: Promise<void> = Promise.resolve(),
) {
  try {
    if (window.neoreadDesktop?.writeClipboardImage) {
      await ready;
      const response = await fetch(url);
      if (!response.ok) throw new Error(response.statusText);
      await window.neoreadDesktop.writeClipboardImage(
        new Uint8Array(await response.arrayBuffer()),
        text,
      );
      return true;
    }
    // Pass the blob as a promise so Safari keeps the click's user activation.
    const image = ready
      .then(() => fetch(url))
      .then((response) => {
        if (!response.ok) throw new Error(response.statusText);
        return response.blob();
      });
    await navigator.clipboard.write([
      new ClipboardItem({
        "image/png": image,
        ...(text && { "text/plain": new Blob([text], { type: "text/plain" }) }),
      }),
    ]);
    return true;
  } catch {
    toast.error(t("复制图片失败"), { id: "neoread-clipboard" });
    return false;
  }
}
