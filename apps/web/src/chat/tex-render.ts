import katex, { type KatexOptions } from "katex";

const katexOptions: KatexOptions = {
  trust: false,
  strict: "warn",
  maxExpand: 100,
  maxSize: 20,
};

// Removes `\tag{…}` / `\tag*{…}` with balanced braces; a malformed tag stays.
// Without a removed tag the value comes back unchanged.
export function stripTeXTags(value: string): string {
  let result = "";
  let index = 0;
  const tag = /\\tag\*?\s*\{/g;
  for (let match = tag.exec(value); match; match = tag.exec(value)) {
    let depth = 1;
    let end = tag.lastIndex;
    for (; end < value.length && depth; end++) {
      if (value[end] === "\\") end++;
      else if (value[end] === "{") depth++;
      else if (value[end] === "}") depth--;
    }
    if (depth) break;
    result += value.slice(index, match.index);
    index = tag.lastIndex = end;
  }
  return index ? (result + value.slice(index)).trim() : value;
}

/**
 * Renders model or note TeX with KaTeX. Models often put display-only syntax
 * (`\tag`, `align`, `equation`) between inline delimiters; such formulas are
 * shown in display mode instead of as a parse error, and a tag KaTeX still
 * rejects (e.g. several tags) is dropped. Anything else keeps KaTeX's inline
 * error rendering so the rest of the message is unaffected.
 */
export function renderTeX(
  value: string,
  display: boolean,
  options: KatexOptions = {},
): { html: string; display: boolean } {
  const render = (tex: string, displayMode: boolean) =>
    katex.renderToString(tex, {
      ...katexOptions,
      ...options,
      displayMode,
      throwOnError: true,
    });
  const retries: [string, boolean][] = [];
  try {
    return { html: render(value, display), display };
  } catch (error) {
    if (!(error instanceof katex.ParseError)) throw error;
    // An escaped quote without an accent argument can be a model's prime.
    if (!display && /[a-zA-Z0-9}]\\'$/.test(value))
      retries.push([value.slice(0, -2) + "'", false]);
    if (!display && /only in display/i.test(error.message))
      retries.push([value, true]);
  }
  // Only a formula that lost a tag and kept a body is worth another try; an
  // empty one would hide KaTeX's readable error.
  const stripped = stripTeXTags(value);
  if (stripped !== value && stripped) retries.push([stripped, true]);
  for (const [tex, displayMode] of retries) {
    try {
      return { html: render(tex, displayMode), display: displayMode };
    } catch (error) {
      if (!(error instanceof katex.ParseError)) throw error;
    }
  }
  return {
    html: katex.renderToString(value, {
      ...katexOptions,
      ...options,
      displayMode: display,
      throwOnError: false,
    }),
    display,
  };
}
