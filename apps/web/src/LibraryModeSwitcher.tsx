import type { LibraryMode } from "@neoread/core";
import { Book, createLucideIcon, type LucideIcon } from "lucide-react";
import { Button } from "@neoread/ui/components/button";

/**
 * lucide's `square-text`, which the pinned lucide-react predates. Keep the
 * glyph data verbatim so the next version bump renders the identical icon.
 */
const SquareText = createLucideIcon("square-text", [
  ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
  ["path", { d: "M7 8h8" }],
  ["path", { d: "M7 12h10" }],
  ["path", { d: "M7 16h6" }],
]);

export const libraryModes: Record<
  LibraryMode,
  {
    label: string;
    description: string;
    short: string;
    icon: LucideIcon;
  }
> = {
  papers: {
    label: "论文库",
    description: "论文、论文信息与引用",
    short: "文库",
    icon: SquareText,
  },
  books: {
    label: "图书库",
    description: "EPUB 与 PDF 书籍、文章",
    short: "书库",
    icon: Book,
  },
};

/** Sidebar header: clicking the current library name switches to the other one. */
export function LibraryModeSwitcher({
  mode,
  onChange,
}: {
  mode: LibraryMode;
  onChange: (mode: LibraryMode) => void;
}) {
  const next: LibraryMode = mode === "papers" ? "books" : "papers";
  return (
    <Button
      variant="ghost"
      className="library-mode-trigger"
      aria-label={`切换到${libraryModes[next].short}，当前为${libraryModes[mode].short}`}
      onClick={() => onChange(next)}
    >
      {/* Remounts on each switch so the new name plays the scale-in. */}
      <span key={mode} className="library-mode-label">
        {libraryModes[mode].short}
      </span>
    </Button>
  );
}
