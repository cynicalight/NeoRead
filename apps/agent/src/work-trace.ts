const previewChars = 8192;
const maxJSONChars = 64 * 1024;

export function traceJSON(value: unknown) {
  if (value === undefined) return {};
  try {
    const encoded = JSON.stringify(value);
    if (encoded && encoded.length <= maxJSONChars) return { value };
  } catch {
    // An extension's display metadata need not be JSON serializable.
  }
  return { truncated: true };
}

export function traceResult(value: unknown, name: string) {
  const result = value as
    | {
        content?: { type: string; text?: string }[];
        details?: { diff?: unknown };
        structuredContent?: Record<string, unknown>;
      }
    | undefined;
  let text = "";
  let truncated = false;
  for (const part of result?.content ?? []) {
    if (part.type !== "text" || typeof part.text !== "string") continue;
    const remaining = previewChars - text.length - (text ? 1 : 0);
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    if (text) text += "\n";
    text +=
      part.text.length > remaining ? part.text.slice(0, remaining) : part.text;
    truncated ||= part.text.length > remaining;
  }
  const structured = result?.structuredContent;
  const exitCode = structured?.exit_code;
  const diff = result?.details?.diff;
  // The Pi MCP adapter can put the protocol envelope in structuredContent.
  // The text blocks are already projected above, with non-text blocks omitted.
  let data: unknown =
    exitCode !== undefined
      ? undefined
      : name.startsWith("mcp__") && Array.isArray(structured?.content)
        ? structured.structuredContent
        : structured;
  if (structured?.type === "image" || structured?.type === "audio") {
    data = { type: structured.type, mimeType: structured.mimeType };
  } else if (data === text) {
    data = undefined;
  }
  if (data === undefined && !truncated && /^[\s]*[\[{]/.test(text)) {
    try {
      data = JSON.parse(text);
      text = "";
    } catch {
      // Text output can resemble JSON without being a complete value.
    }
  }
  const projected = traceJSON(data);
  return {
    text: text || undefined,
    result: projected.value,
    diff: typeof diff === "string" ? diff.slice(0, previewChars) : undefined,
    exitCode:
      typeof exitCode === "number" && Number.isInteger(exitCode)
        ? exitCode
        : undefined,
    truncated:
      truncated ||
      projected.truncated ||
      (typeof diff === "string" && diff.length > previewChars) ||
      undefined,
  };
}
