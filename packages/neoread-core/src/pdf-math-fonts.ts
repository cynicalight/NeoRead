// Elsevier's Distiller-era math fonts (Adv*, not AdvOT*) map their glyphs to
// Latin codes, so PDF.js reports ε as "e", "(" as "ð" and "=" as "¼", with or
// without a ToUnicode map. Fonts are identified by name; prose fonts and the
// italic Latin variables beside them are never touched, so a real "e" stays
// "e". Every replacement is one UTF-16 unit for one, keeping text-layer
// offsets and glyph positions intact. Entries were checked against rendered
// glyphs in three papers.

const keep = "\0";
// TeX's 128-glyph math encodings, indexed by code; keep = leave as extracted.
function cm(rows: string[]) {
  const table = Array.from(rows.join(""));
  if (table.length !== 128) throw new Error("CM table needs 128 entries");
  return table;
}
const cal = keep.repeat(26);
const cmsy = cm([
  "−·×∗÷⋄±∓⊕⊖⊗⊘⊙◯∘•",
  "≍≡⊆⊇≤≥⪯⪰∼≈⊂⊃≪≫≺≻",
  "←→↑↓↔↗↘≃⇐⇒⇑⇓⇔↖↙∝",
  `′∞∈∋△▽${keep}${keep}∀∃¬∅ℜℑ⊤⊥`,
  `ℵ${cal}∪∩⊎∧∨`,
  "⊢⊣⌊⌋⌈⌉{}⟨⟩|‖↕⇕∖≀",
  "√⨿∇∫⊔⊓⊑⊒§†‡¶♣♢♡♠",
]);
const cmex = cm([
  "()[]⌊⌋⌈⌉{}⟨⟩∣‖/\\",
  "()()[]⌊⌋⌈⌉{}⟨⟩/\\",
  "()[]⌊⌋⌈⌉{}⟨⟩/\\/\\",
  "⎛⎞⎡⎤⎣⎦⎢⎥⎧⎫⎩⎭⎨⎬⎪⏐",
  "⎝⎠⎜⎟⟨⟩⨆⨆∮∮⨀⨀⨁⨁⨂⨂",
  "∑∏∫⋃⋂⨄⋀⋁∑∏∫⋃⋂⨄⋀⋁",
  "∐∐ˆˆˆ˜˜˜[]⌊⌋⌈⌉{}",
  // Radical sizes, then its bottom, vertical and top pieces.
  `√√√√√│‾⏐↑↓${keep.repeat(4)}⇑⇓`,
]);
// Only CMMI's symbols; its letters and digits are already Latin.
const cmmi = cm([
  "ΓΔΘΛΞΠΣΥΦΨΩαβγδϵ",
  "ζηθικλμνξπρστυϕχ",
  `ψωεϑϖϱςφ↼↽⇀⇁${keep}${keep}▹◃`,
  `${keep.repeat(10)}.,</>⋆`,
  `∂${keep.repeat(15)}`,
  `${keep.repeat(11)}♭♮♯⌣⌢`,
  `ℓ${keep.repeat(15)}`,
  `${keep.repeat(11)}ıȷ℘${keep}${keep}`,
]);
// Only CMR's accents and specials; ligature slots stay as extracted.
const cmr = cm([
  `ΓΔΘΛΞΠΣΥΦΨΩ${keep.repeat(5)}`,
  "ıȷ`´ˇ˘¯˚¸ßæœøÆŒØ",
  `${keep.repeat(2)}”${keep.repeat(13)}`,
  `${keep.repeat(12)}¡${keep}¿${keep}`,
  keep.repeat(16),
  `${keep.repeat(12)}“${keep}ˆ˙`,
  keep.repeat(16),
  `${keep.repeat(11)}–—˝˜¨`,
]);

interface CodeTable {
  /** CM encoding by original code. */
  base: string[];
  /** Glyphs Distiller moved to named high codes. */
  names?: Record<string, string>;
}
// Distiller renumbers glyphs below 0x20 per document in order of use, but
// keeps their original code in the glyph name ("C8" is CMEX 0x08, "{").
const coded: Record<string, CodeTable> = {
  AdvP4C4E74: {
    base: cmsy,
    names: {
      eth: "(",
      Thorn: ")",
      onehalf: "[",
      C138: "]",
      onequarter: "=",
      thorn: "+",
      quoteright: "≃",
    },
  },
  // The radical's overline repeats a glyph named, and extracted as, "ﬃ".
  AdvP4C4E46: { base: cmex, names: { ffi: "‾", eth: "∫" } },
  AdvP4C4E51: { base: cmmi },
  AdvP4C4E59: { base: cmr, names: { Euro: "¨" } },
};

function pairs(from: string, to: string) {
  return new Map(Array.from(from, (c, i) => [c, to[i]]));
}
// AdvPSMP fonts order Greek alphabetically over Latin a–x.
const greek = pairs(
  "abcdefghijklmnopqrstuvwxABCDEFGHIJKLMNOPQRSTUVWX",
  "αβγδεζηθικλμνξοπρστυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ",
);
// Fonts without renumbered codes: extracted character to Unicode.
const lettered: Record<string, Map<string, string>> = {
  // Some embedded Symbol fonts map glyphs to U+F000 plus the Symbol code.
  Symbol: new Map([
    ["\uf028", "("],
    ["\uf029", ")"],
    ["\uf02b", "+"],
    ["\uf02d", "−"],
    ["\uf03d", "="],
    ["\uf03e", ">"],
    ["\uf04c", "Λ"],
    ["\uf064", "δ"],
    ["\uf068", "η"],
    ["\uf0a3", "≤"],
    ["\uf0b4", "×"],
    ["\uf0b9", "≠"],
    ["\uf0ce", "∈"],
  ]),
  AdvPSMP10: greek,
  AdvPSMP11: greek,
  AdvPSMP12: greek,
  AdvPSMP13: greek,
  AdvMathPi1: pairs("D", "Δ"),
  AdvPS3D56D5: pairs("msu", "μσθ"),
  AdvP586B: pairs("236<", "−×±⩽"),
  AdvPSMSAM10: pairs("6", "⩽"),
  AdvPSMP4: pairs("P", "⩾"),
  AdvPSSym: pairs("Ó", "©"),
};

/** The loaded font as PDF.js exposes it with `fontExtraProperties`. */
interface LoadedFont {
  name?: unknown;
  differences?: string[];
  defaultEncoding?: string[];
  toUnicode?: { _map?: (string | undefined)[] };
}
const resolved = new WeakMap<object, Map<string, string> | null>();

function codeTable(font: LoadedFont, table: CodeTable) {
  // Without the glyph names, renumbered codes cannot be told apart.
  const unicode = font.toUnicode?._map;
  if (!unicode || !font.differences) return null;
  const out = new Map<string, string>();
  for (let code = 0; code < 256; code++) {
    if (unicode[code] === undefined && !font.differences[code]) continue;
    const name = font.differences[code] || font.defaultEncoding?.[code] || "";
    const original = /^C(\d+)$/.exec(name);
    const target =
      table.names?.[name] ??
      table.base[original ? Number(original[1]) : code] ??
      keep;
    const extracted = unicode[code] || String.fromCharCode(code);
    // Word spacing is real space, not CM's glyph in that slot.
    if (target === keep || extracted.length !== 1 || /\s/.test(extracted))
      continue;
    if (!out.has(extracted)) out.set(extracted, target);
  }
  return out;
}

/** The replacement table for a loaded PDF.js font, if it is a known math font. */
export function pdfFontMathTable(font: unknown) {
  if (!font || typeof font !== "object") return;
  if (resolved.has(font)) return resolved.get(font) ?? undefined;
  const { name } = font as LoadedFont;
  const key = typeof name === "string" ? name.replace(/^[A-Z]{6}\+/, "") : "";
  const table = coded[key]
    ? codeTable(font as LoadedFont, coded[key])
    : (lettered[key] ?? null);
  resolved.set(font, table);
  return table ?? undefined;
}

export function pdfMathFontText(text: string, table: Map<string, string>) {
  // getTextContent normalizes the overline glyph "ﬃ" to "ffi".
  if (table.has("ﬃ")) text = text.replaceAll("ffi", "‾‾‾");
  let out = "";
  for (let i = 0; i < text.length; i++) out += table.get(text[i]) ?? text[i];
  return out;
}

interface FontObjects {
  has(id: string): boolean;
  get(id: string): unknown;
}
/**
 * The table for a text item's font. Fonts are known once the page's operator
 * list has loaded them (rendering does); before that text stays unchanged.
 * Renumbered fonts need the document opened with `fontExtraProperties`.
 */
export function pdfItemMathTable(fonts: FontObjects, fontName: string) {
  if (!fontName || !fonts.has(fontName)) return;
  return pdfFontMathTable(fonts.get(fontName));
}

interface TextChunk {
  items: ({ str: string; fontName: string } | object)[];
}
interface TextPage {
  commonObjs: FontObjects;
  streamTextContent(params?: object): ReadableStream<TextChunk>;
}
const installed = Symbol.for("neoread.pdfMathFontText");

/**
 * Restore math-font text for every text consumer of this PDF.js build: the
 * viewer's text layer, getTextContent (which reads this stream) and copies.
 */
export function installPDFMathFontText(page: TextPage) {
  const proto = Object.getPrototypeOf(page) as TextPage & {
    [installed]?: true;
  };
  // Patch only the class that defines the method, never a shared base.
  if (proto[installed] || !Object.hasOwn(proto, "streamTextContent")) return;
  proto[installed] = true;
  const stream = proto.streamTextContent;
  proto.streamTextContent = function (this: TextPage, params?: object) {
    const fonts = this.commonObjs;
    return stream.call(this, params).pipeThrough(
      new TransformStream<TextChunk, TextChunk>({
        transform(chunk, controller) {
          for (const item of chunk.items) {
            if (!("str" in item)) continue;
            const table = pdfItemMathTable(fonts, item.fontName);
            if (table) item.str = pdfMathFontText(item.str, table);
          }
          controller.enqueue(chunk);
        },
      }),
    );
  };
}
