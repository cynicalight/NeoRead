import { toast } from "sonner";
import { t } from "../i18n";
/**
 * Copies through a hidden text field. The async Clipboard API only exists in
 * secure contexts, so pages served over plain HTTP from another host (a LAN
 * preview, for example) need this path.
 */
function copyBySelection(text: string) {
  // The legacy copy command is still the only clipboard outside secure contexts.
  const legacy: { execCommand?: (command: "copy") => boolean } = document;
  if (typeof legacy.execCommand !== "function") return false;
  const previous = document.activeElement;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, i) =>
        selection.getRangeAt(i),
      )
    : [];
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.setAttribute("aria-hidden", "true");
  field.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  // Inside an open dialog, so its focus trap leaves the field focused.
  (
    previous?.closest('[role="dialog"], [role="alertdialog"]') ?? document.body
  ).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return legacy.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement)
      previous.focus({ preventScroll: true });
    if (selection && ranges.length) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
}

/** Missing outside secure contexts, although the DOM types always declare it. */
const asyncClipboard = (): Clipboard | undefined => navigator.clipboard;

async function writeText(text: string) {
  if (window.neoreadDesktop?.writeClipboardText)
    return window.neoreadDesktop.writeClipboardText(text);
  try {
    const clipboard = asyncClipboard();
    if (!clipboard) throw new Error("Clipboard API unavailable");
    await clipboard.writeText(text);
  } catch (error) {
    if (!copyBySelection(text)) throw error;
  }
}

export async function copyText(text: string, successMessage?: string) {
  try {
    await writeText(text);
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
    if (!asyncClipboard() || typeof ClipboardItem === "undefined") {
      // Images need the async Clipboard API; keep the caption at least.
      if (!text || !copyBySelection(text))
        throw new Error("Clipboard API unavailable");
      toast.info(t("当前页面无法复制图片，已复制文字。"), {
        id: "neoread-clipboard",
      });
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
