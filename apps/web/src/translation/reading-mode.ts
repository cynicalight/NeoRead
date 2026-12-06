export type ReadingMode = "source" | "parallel" | "reflow" | "translation";

/** Modes a document offers; one in the reader's own language has no translation side. */
export function availableReadingModes(
  type: "pdf" | "epub",
  nativeLanguage: boolean,
): ReadingMode[] {
  if (!nativeLanguage) return ["source", "parallel", "reflow", "translation"];
  return type === "epub" ? ["source"] : ["source", "reflow"];
}

/** A stored mode may no longer be offered once the document is known to be native. */
export function clampReadingMode(
  mode: ReadingMode,
  type: "pdf" | "epub",
  nativeLanguage: boolean,
): ReadingMode {
  return availableReadingModes(type, nativeLanguage).includes(mode)
    ? mode
    : "source";
}
