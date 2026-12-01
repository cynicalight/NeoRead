import { expect, it } from "vitest";
import { installPDFMathFontText } from "./pdf-math-fonts";

// Loaded fonts as PDF.js exposes them with `fontExtraProperties`. Distiller
// renumbers glyphs below 0x20 per document, so the same extracted "\x04" is
// CMSY "·" (C1) in one paper and "×" (C2) in another.
function symbols(renumbered: Record<number, string>) {
  const differences: string[] = [];
  const map: string[] = [];
  for (const [code, name] of Object.entries(renumbered)) {
    differences[Number(code)] = name;
    map[Number(code)] = "";
  }
  // CMSY's slot 0x20 is "←", but these fonts put a real space there.
  Object.assign(differences, {
    0x20: "space",
    0xbc: "onequarter",
    0xde: "Thorn",
    0xf0: "eth",
  });
  Object.assign(map, { 0x20: " ", 0xbc: "¼", 0xde: "Þ", 0xf0: "ð" });
  return { name: "AACBBE+AdvP4C4E74", differences, toUnicode: { _map: map } };
}
const fonts: Record<string, object> = {
  g_greek: { name: "AABOCD+AdvPSMP10" },
  g_prose: { name: "AABOBB+AdvGulliv-I" },
  g_paperA: symbols({ 2: "C0", 4: "C1" }),
  g_paperB: symbols({ 2: "C0", 4: "C2" }),
  // Opened without fontExtraProperties: renumbered codes are unknowable.
  g_bare: { name: "AACBBE+AdvP4C4E74" },
  g_radical: {
    name: "AACBGH+AdvP4C4E46",
    differences: Object.assign([], { 1: "ffi", 0x71: "q", 0x69: "i" }),
    toUnicode: { _map: Object.assign([], { 1: "ﬃ", 0x71: "q", 0x69: "i" }) },
  },
};
class Page {
  commonObjs = {
    has: (id: string) => id in fonts,
    get: (id: string) => fonts[id],
  };
  constructor(private items: { str: string; fontName: string }[]) {}
  streamTextContent() {
    const items = this.items;
    return new ReadableStream({
      start(controller) {
        controller.enqueue({ items });
        controller.close();
      },
    });
  }
}

async function read(page: Page) {
  const reader = page.streamTextContent().getReader();
  const out: string[] = [];
  for (let r = await reader.read(); !r.done; r = await reader.read())
    out.push(...r.value.items.map((item: { str: string }) => item.str));
  return out;
}

it("restores math fonts by name and glyph, leaving prose and unknown fonts alone", async () => {
  installPDFMathFontText(new Page([]));
  const text = await read(
    new Page([
      { str: "e", fontName: "g_prose" },
      { str: "eh", fontName: "g_greek" },
      { str: "ð Þ ¼ \x02 \x04", fontName: "g_paperA" },
      { str: "\x04", fontName: "g_paperB" },
      { str: "ð \x04", fontName: "g_bare" },
      { str: "e", fontName: "g_unloaded" },
      // Text layer keeps the overline glyph; getTextContent normalizes it.
      { str: "qﬃﬃ i", fontName: "g_radical" },
      { str: "qffiffi", fontName: "g_radical" },
    ]),
  );
  // A real Latin "e" in the prose font stays; the same code in AdvPSMP10 is ε.
  expect(text).toEqual([
    "e",
    "εθ",
    "( ) = − ·",
    "×",
    "ð \x04",
    "e",
    "√‾‾ ]",
    "√‾‾‾‾‾‾",
  ]);
  // One UTF-16 unit per replaced code keeps text-layer offsets.
  expect(text.map((s) => s.length)).toEqual([1, 2, 9, 1, 3, 1, 5, 7]);
});
