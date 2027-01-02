/**
 * `neoread://open?id=<document>[&annotation=<id>][&page=<n>][&href=<epub-chapter>[&block=<id>]]`
 * opens a place in the library.
 */
export const NEOREAD_SCHEME = "neoread";
export const LINK_SCHEMES = [NEOREAD_SCHEME];

export interface NeoReadLinkTarget {
  id: string;
  annotation?: string;
  page?: number;
  /** Relative EPUB chapter path (never a PDF page number). */
  href?: string;
  /** Stable EPUB block ID within `href`. */
  block?: string;
}

const hash = /^[0-9a-f]{32}$/;
const blockPattern = /^[A-Za-z0-9_.:-]{1,128}$/;
const controlChars = /[\x00-\x1f\x7f]/;
const schemePrefix = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isSafeEPUBHref(href: string): boolean {
  if (
    !href ||
    href.length > 512 ||
    href.trim() !== href ||
    controlChars.test(href) ||
    href.includes("\\") ||
    href.startsWith("/") ||
    href.startsWith("//") ||
    schemePrefix.test(href)
  )
    return false;
  const [pathPart] = href.split("#");
  if (!pathPart || pathPart.includes("?")) return false;
  for (const segment of pathPart.split("/")) {
    if (!segment || segment === "." || segment === "..") return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      controlChars.test(decoded)
    )
      return false;
  }
  return true;
}

function isSafeBlockId(block: string): boolean {
  return blockPattern.test(block);
}

export function neoreadLink(target: NeoReadLinkTarget) {
  const query = new URLSearchParams({ id: target.id });
  if (target.annotation) query.set("annotation", target.annotation);
  if (target.page) query.set("page", String(target.page));
  if (target.href && isSafeEPUBHref(target.href)) {
    query.set("href", target.href);
    if (target.block && isSafeBlockId(target.block))
      query.set("block", target.block);
  }
  // Percent-encode parentheses so links stay intact inside Markdown `[text](url)`.
  const encoded = query
    .toString()
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
  return `${NEOREAD_SCHEME}://open?${encoded}`;
}

/** Only the open action with known, well-formed parameters is accepted. */
export function parseNeoReadLink(link: string): NeoReadLinkTarget | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const action = url.hostname || url.pathname.replace(/^\/+/, "");
  const scheme = url.protocol.slice(0, -1);
  if (!LINK_SCHEMES.includes(scheme) || action !== "open") return null;
  const id = url.searchParams.get("id") || "";
  if (!hash.test(id)) return null;
  const target: NeoReadLinkTarget = { id };
  const annotation = url.searchParams.get("annotation");
  if (annotation && hash.test(annotation)) target.annotation = annotation;
  const page = Number(url.searchParams.get("page"));
  if (Number.isInteger(page) && page > 0 && page < 100000) target.page = page;
  const href = url.searchParams.get("href");
  if (href && isSafeEPUBHref(href)) {
    target.href = href;
    const block = url.searchParams.get("block");
    if (block && isSafeBlockId(block)) target.block = block;
  }
  return target;
}
