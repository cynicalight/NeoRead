import type { LibraryMode } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import neoreadLogo from "./assets/neoread-logo.png";

export const libraryModes: Record<
  LibraryMode,
  { label: string; description: string; short: string }
> = {
  papers: {
    label: "论文库",
    description: "论文、论文信息与引用",
    short: "文章",
  },
  books: {
    label: "图书库",
    description: "EPUB 与 PDF 书籍、文章",
    short: "书籍",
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
    <div className="library-mode-switcher">
      <img
        src={neoreadLogo}
        alt=""
        className="library-mode-logo"
        draggable={false}
      />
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
    </div>
  );
}
