import type { MermaidResult } from "./mermaid-render";

const namespace = "http://www.w3.org/2000/svg";
const elements = new Set(
  "svg title desc g path rect circle ellipse line polyline polygon text tspan defs marker linearGradient radialGradient stop clipPath".split(
    " ",
  ),
);
const attributes = new Set(
  `xmlns viewBox preserveAspectRatio id role aria-label aria-labelledby opacity transform
  x y dx dy width height x1 y1 x2 y2 cx cy r rx ry d points pathLength
  fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit color
  font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing textLength lengthAdjust rotate
  marker-start marker-mid marker-end refX refY markerWidth markerHeight markerUnits orient
  clip-path clip-rule clipPathUnits gradientUnits gradientTransform offset stop-color stop-opacity fx fy`.split(
    /\s+/,
  ),
);
const colors = [
  "primary",
  "muted-foreground",
  "picked",
  "destructive",
  "background",
  "foreground",
  "border",
  "muted",
];

export function svgPalette(style: CSSStyleDeclaration) {
  return [
    `color:${style.color}`,
    ...colors.map((name) => `--${name}:${style.getPropertyValue(`--${name}`)}`),
  ].join(";");
}

// Keep the downloaded file inert even when opened outside the image sandbox.
export function staticSvg(source: string, palette: string): MermaidResult {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (source.length > 48000) return { ok: false, reason: "too-large" };
  if (/<!DOCTYPE|<\?/i.test(source)) return invalid;
  // Markdown examples often omit the namespace required by standalone images.
  const xml = source.replace(
    /^\s*<svg\b(?![^>]*\sxmlns\s*=)/,
    `<svg xmlns="${namespace}"`,
  );
  const doc = new DOMParser().parseFromString(xml, "image/svg+xml");
  const root = doc.documentElement;
  if (root.tagName !== "svg" || root.namespaceURI !== namespace) return invalid;
  const box = root
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (!box || box.length !== 4 || !box.every(Number.isFinite)) return invalid;
  const [, , width = 0, height = 0] = box;
  if (width <= 0 || height <= 0 || height > width * 12) return invalid;
  const nodes = doc.getElementsByTagName("*");
  if (nodes.length > 800) return { ok: false, reason: "too-large" };
  for (const node of nodes) {
    if (
      !elements.has(node.tagName) ||
      (node.namespaceURI && node.namespaceURI !== namespace)
    )
      return invalid;
    for (const { name, value } of node.attributes) {
      if (!attributes.has(name) || (name === "xmlns" && value !== namespace))
        return invalid;
      // Only local paint servers, clips and arrowheads. Disallow CSS escapes/comments.
      if (/[\\/]/.test(value) && name !== "xmlns") return invalid;
      if (/url\s*\(/i.test(value) && !/^url\(#[\w.-]+\)$/.test(value))
        return invalid;
    }
  }
  root.setAttribute("style", palette);
  if (!root.hasAttribute("fill")) root.setAttribute("fill", "currentColor");
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  return {
    ok: true,
    svg: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(root.outerHTML)}`,
  };
}
