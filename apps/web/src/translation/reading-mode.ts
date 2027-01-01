export type ToolbarMode = "source" | "parallel" | "reflow" | "translation";
export type ReadingMode = ToolbarMode | "levels";

/** Modes a document offers; one in the reader's own language has no translation side. */
export function availableReadingModes(
  type: "pdf" | "epub",
  nativeLanguage: boolean,
): ToolbarMode[] {
  return nativeLanguage
    ? type === "epub"
      ? ["source"]
      : ["source", "reflow"]
    : ["source", "parallel", "reflow", "translation"];
}

/** A stored mode may no longer be offered once the document is known to be native. */
export function clampReadingMode(
  mode: ReadingMode,
  type: "pdf" | "epub",
  nativeLanguage: boolean,
  paper = false,
): ReadingMode {
  if (mode === "levels") return paper && type === "pdf" ? mode : "source";
  return availableReadingModes(type, nativeLanguage).includes(mode)
    ? mode
    : "source";
}
