import type {
  Annotation,
  Document,
  DocumentNavigation,
  TOCItem,
} from "@neoread/core";
import { t } from "./i18n";
import { documentOrder } from "./annotations";
import { bookmarkPlace } from "./navigation-model";
import {
  citationBlock,
  citationChip,
  citationHref,
  citationLabel,
} from "./note-editor/note-citation-format";
import type { NoteCitationSource } from "./note-editor/note-citations";

const kindLabel = (kind: Annotation["kind"]) =>
  kind === "note" ? t("批注") : kind === "question" ? t("问题") : t("划线");

/** Page for PDFs; the chapter title for EPUBs, never a page number. */
export function citationPlace(
  annotation: Pick<Annotation, "location">,
  outline: TOCItem[],
  navigation: DocumentNavigation,
) {
  const place = bookmarkPlace(annotation.location, outline, navigation);
  // Without a chapter, bookmarkPlace falls back to a generic word.
  return place === t("书签") ? "" : place;
}

/** Citation Markdown for one annotation: the quote block, or only its chip. */
export function annotationCitation(
  doc: Document,
  annotation: Annotation,
  place: string,
  chipOnly = false,
) {
  const label = citationLabel(doc, annotation, place);
  const href = citationHref(doc.id, annotation);
  return chipOnly || !annotation.quote.trim()
    ? citationChip(label, href)
    : citationBlock(annotation.quote, label, href);
}

/** What a document's note can cite: its annotations, in reading order. */
export function paperNoteCitations(
  doc: Document,
  annotations: Annotation[],
  outline: TOCItem[],
  navigation: DocumentNavigation,
  loaded: boolean,
): NoteCitationSource {
  const place = (a: Annotation) => citationPlace(a, outline, navigation);
  const cited = annotations
    .filter((a) => a.kind !== "bookmark" && (a.quote.trim() || a.note.trim()))
    .sort(documentOrder);
  const byId = new Map(cited.map((a) => [a.id, a]));
  return {
    documentId: doc.id,
    items: cited.map((a) => ({
      id: a.id,
      quote: a.quote.replace(/\s+/g, " ").trim(),
      note: a.note.replace(/\s+/g, " ").trim(),
      color: a.color,
      kind: kindLabel(a.kind),
      place: place(a),
    })),
    markdown: (id, chipOnly) => {
      const a = byId.get(id);
      return a ? annotationCitation(doc, a, place(a), chipOnly) : "";
    },
    lookup: (annotationId, documentId) => {
      if (documentId !== doc.id) return {};
      const a = annotations.find((item) => item.id === annotationId);
      if (!a) return loaded ? { missing: true } : {};
      return { color: a.color, quote: a.quote.trim(), location: place(a) };
    },
  };
}
