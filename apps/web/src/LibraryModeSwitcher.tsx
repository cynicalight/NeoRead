import type { LibraryMode } from "@neoread/core";
import {
  Book,
  createLucideIcon,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { t } from "./i18n";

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
    get label() {
      return t("论文库");
    },
    get description() {
      return t("论文、论文信息与引用");
    },
    get short() {
      return t("文库");
    },
    icon: SquareText,
  },
  books: {
    get label() {
      return t("图书库");
    },
    get description() {
      return t("EPUB 与 PDF 书籍、文章");
    },
    get short() {
      return t("书库");
    },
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
      aria-label={t("切换到{{next}}，当前为{{current}}", {
        next: libraryModes[next].short,
        current: libraryModes[mode].short,
      })}
      onClick={() => onChange(next)}
    >
      {/* Remounts on each switch so the new name plays the scale-in. */}
      <span key={mode} className="library-mode-label">
        <LibraryIcon library={mode} className="size-5" />
        <span className="nav-label">{libraryModes[mode].short}</span>
      </span>
    </Button>
  );
}

/** The icon of a library, also used for the documents it holds. */
export function LibraryIcon({
  library,
  ...props
}: { library: LibraryMode } & LucideProps) {
  const Icon = libraryModes[library].icon;
  return <Icon {...props} />;
}
