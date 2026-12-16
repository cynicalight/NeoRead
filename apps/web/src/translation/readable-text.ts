import type { PDFBlock, Processing } from "@neoread/core";

/**
 * A parsed paper whose blocks hold no letter or digit outside figures: its
 * text is drawn as outlines or scanned pixels and only OCR can read it.
 * No blocks yet means they are still loading, not that the paper is empty.
 */
export function lacksReadableText(blocks: PDFBlock[], processing?: Processing) {
  if (!processing || processing.phase === "learning" || processing.reparsing)
    return false;
  return (
    blocks.length > 0 &&
    !blocks.some((b) => !b.image && /[\p{L}\p{N}]/u.test(b.text))
  );
}
