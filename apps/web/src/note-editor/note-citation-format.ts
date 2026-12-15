import {
  neoreadLink,
  type Annotation,
  type Document,
} from "@neoread/core";
import { t } from "../i18n";
import { creatorName, paperCreators, paperYear } from "../papers/format";

const han = /\p{Script=Han}/u;

/** The first author's family name: "Vaswani", or a Han name in full. */
function firstAuthor(doc: Pick<Document, "author" | "metadata">) {
  const [first] = paperCreators(doc);
  if (!first) return "";
  if (first.family) return first.family;
  const name = creatorName(first).trim();
  // "Vaswani, Ashish": the family name comes first.
  if (name.includes(",")) return name.split(",")[0]?.trim() ?? name;
  if (han.test(name)) return name;
  return name.split(/\s+/).pop() ?? name;
}

/**
 * Author-date label for a citation: "Vaswani 等, 2017, p. 3". `place` is the
 * EPUB chapter; EPUB positions never become page numbers.
 */
export function citationLabel(
  doc: Pick<Document, "author" | "metadata" | "title">,
  annotation: Pick<Annotation, "location">,
  place: string,
) {
  const creators = paperCreators(doc).length;
  const author = firstAuthor(doc);
  const who = author
    ? creators > 1
      ? t("{{author}} 等", { author })
      : author
    : doc.title.length > 24
      ? `${doc.title.slice(0, 24).trim()}…`
      : doc.title;
  const where =
    annotation.location.type === "pdf"
      ? `p. ${annotation.location.page}`
      : place;
  return [who, paperYear(doc.metadata), where].filter(Boolean).join(", ");
}

/**
 * `neoread://open?id=…&annotation=…[&page=N]`. The `id` and `annotation`
 * prefix matches `neoreadLink({ id, annotation })`, which marks an
 * annotation as already quoted in a note. PDF links keep the page so they
 * still open the right place after the annotation is deleted.
 */
export function citationHref(
  documentId: string,
  annotation: Pick<Annotation, "id" | "location">,
) {
  return neoreadLink({
    id: documentId,
    annotation: annotation.id,
    page:
      annotation.location.type === "pdf" ? annotation.location.page : undefined,
  });
}

/** Text that stays literal inside a Markdown paragraph or link label. */
export function escapeCitationText(text: string) {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]<~$]/g, "\\$&")
    .replace(/==/g, "\\=\\=");
}

/** `([label](href))`: the inline citation chip. */
export const citationChip = (label: string, href: string) =>
  `([${escapeCitationText(label)}](${href}))`;

/** `> “quote” ([label](href))`: the citation block. */
export const citationBlock = (quote: string, label: string, href: string) =>
  `> “${escapeCitationText(quote)}” ${citationChip(label, href)}`;
