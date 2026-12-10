import type { Document, TOCItem } from "@neoread/core";
import { api, type EPUBExportEntry } from "@neoread/api";
import { buildNavigation, epubTOC } from "./navigation-model";
import { epubNavigationOrders } from "./epub-navigation-order";

function exportEntry(item: TOCItem): EPUBExportEntry {
  const location = item.location.type === "epub" ? item.location : undefined;
  return {
    label: item.label,
    href: location?.href ?? "",
    ...(location?.blockId && { blockId: location.blockId }),
    children: item.children.map(exportEntry),
  };
}

/** The original EPUB with the reader's edited table of contents and bookmarks. */
export async function originalEPUBBlob(doc: Document, signal: AbortSignal) {
  const [annotations, navigation] = await Promise.all([
    api.annotations(doc.id, signal),
    api.navigation(doc.id),
  ]);
  signal.throwIfAborted();
  const edited =
    Object.keys(navigation.entries).length > 0 ||
    annotations.some((a) => a.kind === "bookmark");
  // Untouched navigation keeps the original file byte for byte.
  if (!edited) return api.exportEPUB(doc.id, null, signal);
  const listing = await api.epubChapters(doc.id, signal);
  const outline = epubTOC(listing.toc?.length ? listing.toc : listing.chapters);
  const orders = await epubNavigationOrders(
    doc.id,
    outline,
    annotations,
    signal,
  );
  const tree = buildNavigation(outline, [], annotations, navigation, orders);
  return api.exportEPUB(doc.id, tree.map(exportEntry), signal);
}
