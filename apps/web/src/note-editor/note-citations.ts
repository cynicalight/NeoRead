import { parseNeoReadLink, type NeoReadLinkTarget } from "@neoread/core";

/** What a note shows for the annotation a citation points to. */
export interface NoteCitationInfo {
  color?: string;
  quote?: string;
  location?: string;
  /** The annotation no longer exists. */
  missing?: boolean;
}

/** A `neoread://open` link that cites an annotation, or null. */
export function citationLink(url: string): NeoReadLinkTarget | null {
  const target = parseNeoReadLink(url);
  return target?.annotation ? target : null;
}
