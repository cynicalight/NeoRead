import { parseNeoReadLink, type NeoReadLinkTarget } from "@neoread/core";

/** What a note shows for the annotation a citation points to. */
export interface NoteCitationInfo {
  color?: string;
  quote?: string;
  /** Page or chapter. */
  location?: string;
  /** The annotation no longer exists. */
  missing?: boolean;
}

/** An annotation listed in the citation picker. */
interface CitableAnnotation {
  id: string;
  quote: string;
  note: string;
  color: string;
  /** Kind label: 划线, 批注, 问题. */
  kind: string;
  /** Page or chapter. */
  place: string;
}

/** Annotations a note may cite, with the Markdown that cites each one. */
export interface NoteCitationSource {
  documentId: string;
  items: CitableAnnotation[];
  /** `> “quote” ([label](…))`, or only the `([label](…))` chip. */
  markdown: (id: string, chipOnly: boolean) => string;
  /** Info for any cited annotation, including ones that were deleted. */
  lookup: (annotationId: string, documentId: string) => NoteCitationInfo;
}

/** A `neoread://open` link that cites an annotation, or null. */
export function citationLink(url: string): NeoReadLinkTarget | null {
  const target = parseNeoReadLink(url);
  return target?.annotation ? target : null;
}
