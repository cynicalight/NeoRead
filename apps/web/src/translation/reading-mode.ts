export type ReadingMode =
  "source" | "parallel" | "reflow" | "translation" | "levels";

/** Modes a document offers; one in the reader's own language has no translation side. */
export function availableReadingModes(
  type: "pdf" | "epub",
  nativeLanguage: boolean,
  paper = false,
): ReadingMode[] {
  const modes: ReadingMode[] = nativeLanguage
    ? type === "epub"
      ? ["source"]
      : ["source", "reflow"]
    : ["source", "parallel", "reflow", "translation"];
  if (paper && type === "pdf") modes.push("levels");
  return modes;
}

/** A stored mode may no longer be offered once the document is known to be native. */
export function clampReadingMode(
  mode: ReadingMode,
  type: "pdf" | "epub",
  nativeLanguage: boolean,
  paper = false,
): ReadingMode {
  return availableReadingModes(type, nativeLanguage, paper).includes(mode)
    ? mode
    : "source";
}
