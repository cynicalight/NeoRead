export { zoomCommand } from "./zoom-shortcut";
export { documentTabCommand } from "./document-tab-shortcut";
export { installPDFMathFontText } from "./pdf-math-fonts";
export {
  NEOREAD_SCHEME,
  LINK_SCHEMES,
  neoreadLink,
  parseNeoReadLink,
  type NeoReadLinkTarget,
} from "./neoread-link";

/** Sentence pairs captured when marking; both sides share one annotation. */
export type SentenceLink = {
  origin: "source" | "translation";
  parts: {
    blockId: string;
    sourceHash: string;
    sentenceIndex: number;
    source: string;
    target: string;
  }[];
};
export type PDFLocation = {
  /** One stroke in displayed page fractions (alternating x,y), width in pt. */
  ink?: { points: number[]; width: number };
  /** An excerpt or generated summary has no verbatim range in the PDF. */
  level?: {
    detail: "brief" | "key" | "point" | "topic";
    side: "source" | "target";
    ranges: { blockId: string; start: number; end: number; text: string }[];
  };
  /** Independent source marks split from legacy translation-origin records. */
  sourceAnchors?: {
    blockId: string;
    source: string;
    page: number;
    bounds: { x: number; y: number; width: number; height: number };
    /** UTF-16 offsets in the rendered source paragraph at selection time. */
    start?: number;
    end?: number;
    text?: string;
  }[];
  type: "pdf";
  page: number;
  /** Paragraph visible in the PDF reflow view. */
  reflowBlockId?: string;
  /** Text projection of the same latest paragraph as the PDF coordinates. */
  reflowPosition?: { page: number; blockId: string };
  x?: number;
  y?: number;
  quote?: string;
  /** Search-only paragraph context and UTF-16 offset of the selected match. */
  quoteContext?: { text: string; start: number };
  sentenceLink?: SentenceLink;
  translation?: TranslationLocation;
  rects?: { x: number; y: number; width: number; height: number }[];
};
export type TranslationRecoveryAnchor = {
  /** Source sentence text survives changes to translation sentence boundaries. */
  sourceText?: string;
  /** Entire paragraph target; detects offsets shifted by preceding sentences. */
  targetText?: string;
  recovered?: boolean;
  wholeSentence?: boolean;
  matchedQuote?: string;
};
export type TranslationLocation = TranslationRecoveryAnchor & {
  blockId: string;
  sourceHash: string;
  sentenceIndexes: number[];
  start: number;
  end: number;
  ranges?: (TranslationRecoveryAnchor & {
    blockId: string;
    sourceHash: string;
    sentenceIndexes: number[];
    start: number;
    end: number;
    quote: string;
    /** Rendered paragraph text used to interpret the UTF-16 offsets. */
    renderedText?: string;
    location?: EPUBLocation;
  })[];
};
export type EPUBLocation = {
  /** Zero-based publication chapter and chapter-local block positions. */
  order?: { chapter: number; block: number };
  /** A historical location could not be safely migrated; retain its note. */
  unresolved?: boolean;
  blockId?: string;
  /** UTF-16 offsets in block text; endBlockId supports multi-paragraph selections. */
  start?: number;
  end?: number;
  endBlockId?: string;
  /** Chapter containing the end of a cross-chapter selection. */
  endHref?: string;
  type: "epub";
  href: string;
  sentenceLink?: SentenceLink;
  translation?: TranslationLocation;
  progression?: number;
  quote?: string;
};
export type DocumentLocation = PDFLocation | EPUBLocation;
export type DocumentCategory = "book" | "article" | "paper";
/** Books and papers are separate libraries; large PDFs require confirmation. */
export type LibraryMode = "books" | "papers";
export type PaperItemType =
  | "journal"
  | "conference"
  | "preprint"
  | "thesis"
  | "book"
  | "chapter"
  | "report"
  | "other";
/** CSL-style name: given/family for split names, name for one literal name. */
export interface Creator {
  given?: string;
  family?: string;
  name?: string;
}
export type MetadataSource = "file" | "lookup" | "manual";
export interface PaperMetadata {
  itemType?: PaperItemType;
  suggestedTitle?: string;
  /** Suggestions hidden for this document only, independent of manual links. */
  dismissedRelated?: string[];
  translatedTitle?: string;
  shortTitle?: string;
  creators?: Creator[];
  affiliation?: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD. */
  date?: string;
  venue?: string;
  venueShort?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  doi?: string;
  arxiv?: string;
  isbn?: string;
  url?: string;
  abstract?: string;
  language?: string;
  /** The reader's own note on the item; never looked up. */
  remark?: string;
  /** The reader's own 1–5 star rating; absent or 0 when unrated. */
  rating?: number;
  /** Where each field came from; successful lookups can replace existing values. */
  sources?: Partial<Record<string, MetadataSource>>;
  /** Automatic lookup state for papers imported from files. */
  lookup?: "pending" | "done" | "notFound" | "failed";
  lookedUpAt?: string;
}
export type PaperMetadataField = Exclude<
  keyof PaperMetadata,
  "sources" | "lookup" | "lookedUpAt" | "suggestedTitle" | "dismissedRelated"
>;
export type ReadingStatus = "unread" | "reading" | "done";
export type PaperSort =
  | "opened"
  | "added"
  | "year"
  | "published"
  | "progress"
  | "size"
  | "title"
  | "author"
  | "venue"
  | "status"
  | "notes";
/** Metadata columns of the paper table. */
export type PaperColumn =
  | "authors"
  | "year"
  | "published"
  | "tags"
  | "progress"
  | "doi"
  | "arxiv"
  | "size"
  | "venue"
  | "added"
  | "opened"
  | "notes"
  | "status"
  | "remark";
export interface JournalRankBadge {
  key: string;
  name: string;
  value: string;
  subject?: string;
  year?: string;
}
export interface JournalRankResult {
  status: "found" | "notFound" | "notApplicable" | "noVenue" | "disabled";
  badges: JournalRankBadge[];
  checkedAt?: string;
}
export interface JournalRankConfig {
  enabled: boolean;
  hasKey: boolean;
  filterMode: "include" | "exclude";
  selected: string[];
  available: { key: string; name: string }[];
}
/** Sidebar organization kept separately by the book and paper libraries. */
export interface LibrarySidebarPreferences {
  /** Category (folder) order, including categories without documents. */
  categories?: string[];
  /** Pinned sidebar entries: "view:<id>", "folder:<path>", "smart:<id>" or "doc:<id>". */
  pinned?: string[];
  /** Hidden built-in views ("view:<id>") and categories ("folder:<path>", "smart:<id>"). */
  hidden?: string[];
  /** Categories whose subcategories are folded in the sidebar. */
  collapsed?: string[];
  /** Folded sidebar sections, by heading ("置顶", "阅读", "分类", "最近阅读"). */
  collapsedSections?: string[];
  /** A category also lists documents filed in its subcategories (default on). */
  subcategoryItems?: boolean;
  /** Colored categories; the n-th one is toggled with the number key n. */
  colorCategories?: { name: string; color: string }[];
}
export interface PaperLibraryPreferences extends LibrarySidebarPreferences {
  /** Categories that collect every paper carrying all of their tags. */
  smartCategories?: SmartCategory[];
  /** Paper pairs ("<id>:<id>", ids sorted) marked as not duplicates. */
  notDuplicates?: string[];
  sort?: PaperSort;
  /** Reverse the natural order of `sort`. */
  sortReverse?: boolean;
  /** Paper display; table by default, and a legacy "list" also shows as cards. */
  layout?: "card" | "table" | "graph";
  /** Show author names under paper titles (default on). */
  showAuthors?: boolean;
  /** Size of paper cards relative to the default. */
  cardScale?: number;
  /** Visible table columns in order. */
  columns?: PaperColumn[];
  /** Whether the title column is shown (default on). */
  showTitle?: boolean;
  /** Order of all table columns, including hidden ones. */
  columnOrder?: ("title" | PaperColumn)[];
  /** Widths of resized table columns in CSS pixels. */
  columnWidths?: Partial<Record<"title" | PaperColumn, number>>;
  /** Width of the paper detail panel in CSS pixels. */
  detailWidth?: number;
  /** Look up metadata from the DOI or arXiv ID printed in imported PDFs. */
  autoLookup?: boolean;
  citationStyle?: "gb7714" | "apa" | "bibtex" | "ris" | "csl-json";
  citationOrder?: "author" | "year" | "custom";
}
export interface BookLibraryPreferences extends LibrarySidebarPreferences {
  /** Width of the book detail panel in CSS pixels. */
  detailWidth?: number;
  /** Size of book cards relative to the default. */
  cardScale?: number;
}
export interface SmartCategory {
  id: string;
  name: string;
  /** A paper belongs when it has every one of these tags. */
  tags: string[];
}
export interface LibraryPreferences {
  /** Optional contact email sent only to Crossref for its polite pool. */
  crossrefEmail?: string;
  /** Library opened at startup; defaults to papers. */
  primaryMode?: LibraryMode;
  mode?: LibraryMode;
  /** Show saved title translations in both libraries (default off). */
  showBilingualTitles?: boolean;
  papers?: PaperLibraryPreferences;
  books?: BookLibraryPreferences;
}
/** First-run guide and release notes, stored with the library. */
export interface GuidePreferences {
  /** Bundled paper installed only when this library was first created. */
  exampleDocumentId?: string;
  /** The full onboarding was finished or skipped. */
  onboarded?: boolean;
  /** The app version whose release notes were last handled. */
  seenVersion?: string;
}
export interface TagBoard {
  id: string;
  name: string;
  tags: string[];
  match: "all" | "any";
}
export interface Document {
  category: DocumentCategory;
  categorySource: "default" | "ai" | "manual";
  classificationStatus: "idle" | "pending" | "running" | "failed" | "done";
  classificationError: string;
  tags: string[];
  /** Paper-library categories; "a/b" is nested in "a". */
  folders: string[];
  library: LibraryMode;
  /** Set while the document is in the trash. */
  deletedAt?: string;
  metadata: PaperMetadata;
  readingStatus: ReadingStatus;
  noteCount: number;
  /** Additional files and links, excluding the primary PDF. */
  attachmentCount?: number;
  /** Highlights and underlines. */
  highlightCount: number;
  /** Questions without an answer that are not resolved. */
  openQuestionCount: number;
  /** Documents linked as related, in both directions; may include trashed ones. */
  related: string[];
  id: string;
  type: "epub" | "pdf";
  title: string;
  author: string;
  size: number;
  createdAt: string;
  lastOpenedAt: string;
  favorite: boolean;
  progress?: DocumentLocation;
  percentage: number;
}
export type NavigationKind = "heading" | "bookmark";
export interface NavigationEdit {
  label?: string;
  kind?: NavigationKind;
  /** Missing means automatic placement; null explicitly moves to the root. */
  parentId?: string | null;
  collapsed?: boolean;
  deleted?: boolean;
}
export interface DocumentNavigation {
  revision: number;
  entries: Record<string, NavigationEdit>;
}
export interface TOCItem {
  kind?: NavigationKind;
  originalLabel?: string;
  /** Canonical source reading order, independent of the edited hierarchy. */
  order?: number[];

  id: string;
  label: string;
  location: DocumentLocation;
  children: TOCItem[];
}
export interface Annotation {
  id: string;
  documentId: string;
  kind: "highlight" | "underline" | "note" | "question" | "bookmark" | "ink";
  location: DocumentLocation;
  quote: string;
  /** The note text, or the question for a question. */
  note: string;
  color: string;
  createdAt: string;
  /** Chat message that answers a question. */
  answerId?: string;
  /** A question closed without an answer. */
  resolved?: boolean;
  /** Chat answers appended to the note, each once. */
  answerIds?: string[];
  /** The reader's labels for filtering annotations. */
  tags?: string[];
  /** Where the always-shown note card sits; absent → its default place. */
  card?: AnnotationCard;
}
/** Order of a paragraph, used when its block ID no longer exists. */
export type AnnotationCardOrder =
  | { chapter: number; block: number }
  | { page: number; block: number };
/** Where an always-shown note card sits; every field is optional. */
export interface AnnotationCard {
  /** Resized box in card units, shared by every view; absent → fit text. */
  w?: number;
  h?: number;
  /** Original PDF page: card top-left from the annotation end, card units. */
  page?: { x: number; y: number };
  /** Reflowed, translated and EPUB text: relative to one paragraph box. */
  text?: {
    blockId: string;
    side: "source" | "translation";
    /** 0,0 = box top-left, 1,1 = bottom-right; unclamped. */
    u: number;
    v: number;
    order?: AnnotationCardOrder;
  };
}
export interface SearchResult {
  id: string;
  excerpt: string;
  location: DocumentLocation;
  blockId?: string;
  side?: "source" | "translation";
}
export interface SelectionAnchor {
  x: number;
  top: number;
  bottom: number;
  /** Top of the selection's first painted line; editors open above it. */
  first?: number;
}
export interface ReaderSelection {
  /** Independent sides selected together, saved as separate highlights. */
  parts?: ReaderSelection[];
  /** Nearby source text, captured before the DOM selection is cleared. */
  context?: { before: string; after: string };
  /** Transient renderer viewport position; never persist as a document anchor. */
  anchor?: SelectionAnchor;
  /** Set when the text was quoted from a saved annotation, not the reader. */
  annotationId?: string;
  text: string;
  location: DocumentLocation;
}
/** Ink draws on PDF pages. The other marking tools act on text selections. */
export type AnnotationTool =
  "select" | "highlight" | "underline" | "note" | "ink";
export type AnnotationToolbarPosition = "top" | "bottom" | "left" | "right";
export interface ReaderAnnotationTarget {
  ids: string[];
  anchor: SelectionAnchor;
}
export type Appearance = "light" | "sepia" | "dark" | "system";
/** Last user-chosen reading layout, shared by PDF and EPUB documents. */
export interface ReaderLayout {
  /** Expanded sidebar widths as percentages of the full reading workspace. */
  navigationWidth: number;
  assistantWidth: number;
  navigationOpen: boolean;
  assistantOpen: boolean;
  /** Source width in parallel mode, independent of its left/right position. */
  sourceWidth: number;
  swapped: boolean;
  /** Parallel mode stacks source and translation top and bottom. */
  stacked: boolean;
}
export interface ReaderTheme {
  /** Ordered open documents and the selected document; null selects the library. */
  readingSession?: { documentIds: string[]; activeId: string | null };
  /** App-controlled motion preference; independent of the operating system. */
  reducedMotion?: boolean;
  readerLayout?: Partial<ReaderLayout>;
  /** Opt in to copying text selections and selected annotations. */
  autoCopySelection?: boolean;
  /** Remembered library navigation sidebar width, in CSS pixels. */
  librarySidebarWidth?: number;
  /** Remembered workbench sidebar width, in CSS pixels. */
  workbenchSidebarWidth?: number;
  /** Remembered library quick chat panel width, in CSS pixels. */
  quickChatWidth?: number;
  /** The language the reader reads natively: matching documents skip translation. */
  primaryLanguage?: "zh" | "en";
  autoTranslatePDF?: boolean;
  /** 0 means manual only; otherwise auto translate papers up to this many pages. */
  autoTranslateMaxPages?: number;
  /** Concurrent formula and table image conversions, 1–5. */
  formulaConcurrency?: number;
  /** Concurrent documents in the translation queue, 1–5. */
  documentTranslationConcurrency?: number;
  /** Concurrent text translation batches per document, 1–5. */
  textTranslationConcurrency?: number;
  /** Opt in to local capture of source text and model replies on failed translation attempts. */
  translationFailureDetails?: boolean;
  /** How figures and embedded images are displayed when a PDF uses dark mode. */
  pdfDarkImageMode?: "preserve" | "invert" | "adaptive";
  /** Contrast used for PDF text and paper while the dark reading appearance is active. */
  pdfDarkContrast?: "high" | "soft";
  autoGenerateOverview?: boolean;
  appearance?: Appearance;
  /** Following the system: the palette used while the system is light. */
  systemLightMode?: "light" | "sepia";
  /** Following the system: graphite ("soft") or pure black ("high") PDFs while dark. */
  systemDarkContrast?: "high" | "soft";
  /** Custom #rrggbb accents, keyed by the resolved appearance. */
  brandColors?: Partial<Record<"light" | "sepia" | "dark" | "black", string>>;
  hoverColors?: ReaderTheme["brandColors"];
  mode: "light" | "sepia" | "dark";
  fontSize: number;
  /** "sans-serif", "serif" or an installed font family name. */
  fontFamily: string;
  /** Reflowable source text weight. */
  fontWeight?: "normal" | "bold";
  lineHeight: number;
  /** Rendered text inset in px from each side of its reading pane. */
  readingMargin: number;
  scroll: boolean;
  zoom: number | "width";
  /** Explicit zoom preferences for individual PDFs; global zoom is the fallback. */
  documentZooms?: Record<string, number | "width">;
  /** Last reading mode for each PDF or EPUB, restored when reopened. */
  documentReadingModes?: Record<
    string,
    "source" | "parallel" | "reflow" | "translation" | "levels"
  >;
  /** Translated text size in rem; smaller than the source by default. */
  translationFontSize?: number;
  /** AI conversation text scale; 1 keeps the existing size. */
  assistantFontScale?: number;
  /** AI conversation font: "sans-serif" keeps the interface font. */
  assistantFontFamily?: string;
  assistantFontWeight?: "normal" | "bold";
  showAgentTokenUsage?: boolean;
  /** "sans-serif", "serif" or an installed font family name. */
  translationFontFamily?: string;
  /** Show the matching sentence on hover. */
  linkTranslationAnnotations?: boolean;
  /** Project annotations onto the matching sentence in parallel mode. */
  syncTranslationAnnotations?: boolean;
  /** The active reading mode uses a reflowed text column. */
  textReflow?: boolean;
  /** Show only reflowed source text in PDF original mode. */
  sourceReflow?: boolean;
  /** Initial scroll synchronization in parallel PDF reading, on unless false. */
  pdfSyncScrollByDefault?: boolean;
  /** The reading mode switch shows icons without labels; on unless false. */
  readingModeIconsOnly?: boolean;
  /** Translation panes show formula images instead of their conversion; on unless false. */
  formulaOriginal?: boolean;
  /** Translation panes show table images instead of their conversion; on unless false. */
  tableOriginal?: boolean;
  /** Clicking a paragraph centers and outlines it, with or without reflow. */
  blockFocus?: boolean;
  translationFontWeight?: "normal" | "bold";
  /** The highlight palette, in order; the defaults apply when unset. */
  highlightColors?: HighlightColor[];
  /** Reflowable EPUB text scrolls vertically unless pages are chosen. */
  epubFlow?: "scroll" | "paginated";
  /**
   * Show note cards without hovering: pinned to the original PDF page, and at
   * a default place in reflowed, translated and EPUB text.
   */
  alwaysShowAnnotationCards?: boolean;
  /** Annotation note card opacity, 0.2–1. */
  annotationCardOpacity?: number;
  /**
   * Legacy, read only: per annotation, in card units (CSS px at 100% PDF
   * zoom), the card's top-left from the end of its annotation on the PDF page
   * and an optional resized box. Cards now store `Annotation.card`; this
   * applies only to annotations without one.
   */
  annotationCardLayouts?: Record<
    string,
    { x?: number; y?: number; w?: number; h?: number }
  >;
  /** The text selection toolbar opens on right click instead of on selecting. */
  selectionToolbarOnContextMenu?: boolean;
  /** Tools left out of the text selection toolbar; tools added later show by default. */
  hiddenSelectionTools?: SelectionTool[];
  /** Shows the floating annotation tool bar; hidden, selecting is the only tool. */
  annotationToolbarShown?: boolean;
  /** Edge of the reading area the floating annotation tool bar docks to. */
  annotationToolbarPosition?: AnnotationToolbarPosition;
}
/** The text selection toolbar's tools, in toolbar order. */
export const selectionTools = [
  "highlight",
  "underline",
  "note",
  "question",
  "askAI",
  "quote",
  "citeNote",
  "translate",
] as const;
export type SelectionTool = (typeof selectionTools)[number];
export function validBrandColor(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 7 &&
    /^#[0-9a-f]{6}$/i.test(value)
  );
}

/** Keep only the four bounded color values when forwarding settings to another process. */
export function safeBrandColors(value: unknown): ReaderTheme["brandColors"] {
  if (!value || typeof value !== "object") return undefined;
  const colors: NonNullable<ReaderTheme["brandColors"]> = {};
  for (const mode of ["light", "sepia", "dark", "black"] as const) {
    const color = (value as Record<string, unknown>)[mode];
    if (validBrandColor(color)) colors[mode] = color;
  }
  return Object.keys(colors).length ? colors : undefined;
}

export interface HighlightColor {
  /** #rrggbb */
  value: string;
  label: string;
}
export const defaultTheme: ReaderTheme = {
  reducedMotion: false,
  autoCopySelection: false,
  autoTranslatePDF: true,
  pdfDarkImageMode: "adaptive",
  pdfDarkContrast: "soft",
  autoGenerateOverview: false,
  appearance: "system",
  mode: "light",
  fontSize: 1.15,
  fontFamily: "serif",
  fontWeight: "normal",
  lineHeight: 1.8,
  readingMargin: 32,
  scroll: false,
  zoom: "width",
  translationFontSize: 1,
  assistantFontScale: 1,
  assistantFontFamily: "sans-serif",
  assistantFontWeight: "normal",
  showAgentTokenUsage: false,
  translationFontFamily: "serif",
  translationFontWeight: "bold",
  linkTranslationAnnotations: true,
  syncTranslationAnnotations: true,
  textReflow: false,
  sourceReflow: false,
  pdfSyncScrollByDefault: true,
  readingModeIconsOnly: true,
  formulaOriginal: true,
  tableOriginal: true,
  blockFocus: true,
  epubFlow: "scroll",
  alwaysShowAnnotationCards: true,
  annotationCardOpacity: 0.8,
  selectionToolbarOnContextMenu: false,
};
export type PDFBlockAction =
  | "attach"
  | "preview"
  | "copy"
  | "explain"
  | "translate"
  | "note"
  | "removeNote";
export interface ReadingAnchor {
  blockId: string;
  fraction: number;
}
/** Kept for PDF consumers; the anchor itself has no page coordinates. */
export type PDFReadingAnchor = ReadingAnchor;
export interface PDFPassage {
  blockId: string;
  sources: string[];
  /** Offset in source text after removing whitespace and soft hyphens. */
  sourceOffset?: number;
}
export interface PDFSentenceLink {
  blockId: string;
  sentenceIndexes: number[];
}
/** The target region of a hovered internal PDF link, rendered as an image. */
export interface LinkPreview {
  /** The link's rectangle in viewport coordinates. */
  anchor: { left: number; top: number; width: number; height: number };
  page: number;
  image: string;
  /** Image width divided by height. */
  ratio: number;
  /** Exact target for the preview's explicit navigation control. */
  location?: PDFLocation;
  /** Re-render the crop from the PDF at the requested physical pixel width. */
  renderImage?: (width: number, signal: AbortSignal) => Promise<string>;
}
/**
 * A paragraph-specific icon action in a hovered block's toolbar, shown before
 * the shared ones. `icon` is an element of the renderer's UI framework.
 */
export interface ReaderBlockTool {
  action: string;
  label: string;
  icon: unknown;
  run: () => void;
}
export interface ReaderEvents {
  /** Show (or hide with null) a preview of an internal link's target. */
  linkPreview?: (preview: LinkPreview | null) => void;
  /** An internal link is about to move away from this location. */
  internalLink?: (origin: DocumentLocation) => void;
  epubInteraction?: () => void;
  /** Block and fractional position at the vertical viewport midpoint. */
  epubReadingAnchor?: (blockId: string, fraction?: number) => void;
  /** Only paragraphs retained by the EPUB reader window. */
  epubBlocksChanged?: (blocks: EPUBReadingBlock[]) => void;
  /** Pointer over an EPUB paragraph, or null when it leaves. */
  epubBlockHover?: (blockId: string | null) => void;
  /** A click on an EPUB paragraph; the default centers it in the source. */
  epubBlockFocus?: (blockId: string) => void;
  /**
   * The copy, ask-AI or preview button on a hovered EPUB paragraph.
   * `translation` quotes the paragraph's complete translation when the button
   * belongs to the translation pane.
   */
  epubBlockAction?: (
    block: EPUBReadingBlock,
    action: PDFBlockAction,
    translation?: ReaderSelection,
  ) => void;
  /** Paragraph-specific actions for a hovered EPUB paragraph's toolbar. */
  epubBlockTools?: (block: EPUBReadingBlock) => ReaderBlockTool[];
  blockHover?: (block: PDFBlock | null) => void;
  annotation?: (target: ReaderAnnotationTarget | null) => void;
  /** Hover preview only; never select or copy annotation text. */
  annotationHover?: (target: ReaderAnnotationTarget | null) => void;
  zoom?: (
    zoom: ReaderTheme["zoom"],
    origin?: "focus" | "layout",
    widthRatio?: number,
  ) => void;
  readingAnchor?: (anchor: PDFReadingAnchor) => void;
  blockFocus?: (block: PDFBlock) => void;
  /** Like `epubBlockAction`, for parsed PDF blocks. */
  blockAction?: (
    block: PDFBlock,
    action: PDFBlockAction,
    translation?: ReaderSelection,
  ) => void;
  location: (location: DocumentLocation, percentage: number) => void;
  selection: (selection: ReaderSelection | null) => void;
}
export interface ReaderAdapter {
  open(document: Document): Promise<void>;
  getTOC(): Promise<TOCItem[]>;
  getPageCount?(): number;
  getLocation(): DocumentLocation;
  goTo(location: DocumentLocation): Promise<void>;
  next(): Promise<void>;
  previous(): Promise<void>;
  search(query: string): Promise<SearchResult[]>;
  getSelection(): ReaderSelection | null;
  clearSelection(): void;
  highlight(annotations: Annotation[]): Promise<void>;
  setInkTool?(tool?: {
    color: string;
    width: number;
    save: (location: PDFLocation) => Promise<void>;
  }): void;
  setTheme(theme: ReaderTheme): Promise<void>;
  /** Layout choices that must apply before the first page is shown. */
  preferTheme?(theme: ReaderTheme): void;
  getContext(): Promise<string>;
  /** Check a saved viewport by default, or the exact point of a PDF excerpt. */
  isNear?(location: DocumentLocation, target?: "viewport" | "point"): boolean;
  setBlocks?(blocks: PDFBlock[]): void;
  setSearchBlocks?(blockIds: string[]): void;
  setEPUBBlocks?(blocks: EPUBReadingBlock[]): void;
  getEPUBChapters?(): EPUBChapter[];
  focusEPUBLocations?(locations: EPUBLocation[]): Promise<void>;
  hoverBlock?(blockId: string | null): void;
  /** Re-renders a PDF block from vectors; `width` targets device pixels. */
  renderBlockImage?(
    blockId: string,
    signal: AbortSignal,
    width?: number,
    theme?: ReaderTheme,
  ): Promise<Blob>;
  followBlock?(anchor: ReadingAnchor): Promise<void>;
  previewCitation?(
    location: PDFLocation,
    anchor: HTMLAnchorElement,
  ): Promise<void>;
  hideCitationPreview?(): void;
  resolveCitation?(
    blockId: string,
    label: string,
  ): Promise<PDFLocation | undefined>;
  focusSentences?(
    blockId: string,
    sources: string[],
    scroll?: boolean,
  ): Promise<void>;
  sentenceRanges?(passages: PDFPassage[]): Range[];
  /** Source marks the adapter draws itself, with their current ranges. */
  annotationRanges?(): { annotation: Annotation; range: Range }[];
  prepareAnnotation?(selection: ReaderSelection): Promise<ReaderSelection>;
  focusPassages?(passages: PDFPassage[], scroll?: boolean): Promise<void>;
  matchSentences?(
    location: PDFLocation,
    translations: TranslationBlock[],
  ): PDFSentenceLink[];
  focusBlock?(blockId: string, layout: "source" | "parallel"): Promise<void>;
  /** Center the paragraph containing a saved location, like clicking it. */
  focusLocation?(location: DocumentLocation): Promise<void>;
  /** Scroll a saved annotation into view at once, keeping the zoom. */
  jumpToAnnotation?(location: DocumentLocation): Promise<void>;
  /** Center the source block for a chat reference when one can be located. */
  focusReference?(location: DocumentLocation, text: string): Promise<boolean>;
  /** Briefly mark the source block after following a chat reference. */
  flashReference?(location: DocumentLocation, text: string): void;
  /** Save single-pane PDF zoom before a synchronized mode transition. */
  captureSourceZoom?(): void;
  /** Restore zoom and center after single-pane layout commits. Returns true when
   * the center was restored, false when only the zoom was, and undefined when
   * nothing was saved. "paragraph" leaves positioning to the caller. */
  restoreSourceZoom?(
    center?: "saved" | "current" | "paragraph",
  ): boolean | undefined;
  /** Drop a saved snapshot after newer input supersedes its restoration. */
  discardSourceZoom?(): void;
  cancelBlockFocus?(): void;
  /** Re-render the hovered paragraph's toolbar after its tools changed. */
  refreshBlockTools?(): void;
  destroy(): Promise<void>;
}
export function locationLabel(location?: DocumentLocation): string {
  if (!location) return "尚未开始";
  return location.type === "pdf"
    ? `第 ${location.page} 页`
    : `章节进度 ${Math.round((location.progression ?? 0) * 100)}%`;
}
export interface Provider {
  authMethod?: "oauth";
  id: "codex" | "claude" | "kimi" | "api";
  installed: boolean;
  authenticated: boolean;
  status: string;
}
export interface SourceReference {
  /** Rendered page evidence, separate from extracted text. */
  pageImage?: {
    page: number;
    width: number;
    height: number;
    bytes: number;
    sourceId: string;
    corpusRevision: string;
    contentHash: string;
  };
  /** Validated source label from a completed document answer. */
  sourceId?: string;
  /** Original paragraph returned by document search or reading. */
  blockId?: string;
  corpusRevision?: string;
  contentHash?: string;
  precision?: "page" | "block" | "paragraph";
  text: string;
  location: DocumentLocation;
  kind?: "selection" | "section";
  /** The saved annotation a selection was quoted from, if not the reader. */
  annotationId?: string;
}
export interface ImageAttachment {
  id: string;
  page: number;
  label: string;
  caption?: string;
}
export interface WorkToolTrace {
  engine?: "pi" | "go";
  request?: string;
  output?: string;
  result?: string;
  diff?: string;
  exitCode?: number;
  durationMs?: number;
  truncated?: boolean;
}
export interface LibraryResourceRef {
  id: string;
  kind: "document" | "passage" | "annotation";
  documentId: string;
  title: string;
  label?: string;
  blockId?: string;
  page?: number;
  href?: string;
  annotationId?: string;
  contentHash?: string;
}

export interface ToolActivity {
  id: string;
  kind: "search" | "web" | "tool";
  tool: string;
  title: string;
  target?: string;
  url?: string;
  status:
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | "unavailable"
    | "deferred";
  detail?: string;
  startedAt: string;
  finishedAt?: string;
  work?: WorkToolTrace;
  resources?: LibraryResourceRef[];
}
export interface WebSource {
  id: string;
  url: string;
  title: string;
  text?: string;
  kind: "search" | "page";
  retrievedAt: string;
  publishedAt?: string;
  truncated?: boolean;
}
export type WorkTimelinePart =
  | { kind: "reasoning" | "commentary"; text: string }
  | { kind: "tool"; toolId: string };

export interface WorkbenchFolderPlan {
  library: LibraryMode;
  create: string[];
  assignments: {
    documentId: string;
    title: string;
    to: string;
    from?: string;
    before: string[];
  }[];
  deleteFolders?: { path: string; documentCount: number }[];
  trashPapers?: { documentId: string; title: string; createdAt: string }[];
  appliedAt?: string;
}

export interface Message {
  usage?: TokenCounts;
  /** Local skill name explicitly selected for this user question. */
  skill?: string;
  /** Saved permission for this question. An omitted value means false. */
  webSearch?: boolean;
  tools?: ToolActivity[];
  workTimeline?: WorkTimelinePart[];
  workbenchReportDraft?: {
    title: string;
    content: string;
    published?: boolean;
    resources?: LibraryResourceRef[];
  };
  workbenchFolderPlan?: WorkbenchFolderPlan;
  chatRun?: ChatRun;
  /** History-only applied instructions inherited by a fork, not a managed run. */
  appliedInstructions?: ChatRunInstruction[];
  webSources?: WebSource[];
  sessionId?: string;
  /** Provider-returned thinking, displayed separately and never added to answer context. */
  reasoning?: string;
  /** Navigation snapshot at send time; not an original-text citation. */
  readingLocation?: DocumentLocation;
  attachments?: ImageAttachment[];
  context?: string;
  /** Optional explicit scope, independent of the document being read. */
  libraries?: LibraryMode[];
  documentIds?: string[];
  references?: SourceReference[];
  id: string;
  /** The document being read on this turn, or empty in the workbench. */
  documentId: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface ProcessingStage {
  status: "queued" | "running" | "waiting" | "failed" | "complete";
  detail: string;
  warning?: string;
}
export interface Processing {
  retranslating?: boolean;
  /** A re-recognition still parsing its new layout; nothing is translated yet. */
  reparsing?: boolean;
  /** Changes when a reparse publishes new source; readers reload source and translations. */
  layoutRevision?: string;
  autoTranslateMaxPages?: number;
  manualTranslation?: boolean;
  enabled?: boolean;
  /** Persisted execution scope. A chapter request supersedes paragraph work. */
  translationBlocks?: string[];
  translationScopeKind?: "paragraph" | "chapter";
  translating?: ProcessingStage;
  /** Image conversions: formulas and tables, independent of text. */
  converting?: ProcessingStage;
  conversionsDone?: number;
  conversionsTotal?: number;
  usageTracked?: boolean;
  startedAt?: string;
  completedAt?: string;
  incomplete?: boolean;
  documentId: string;
  phase: "learning" | "translating" | "ready";
  status: "queued" | "running" | "waiting" | "failed" | "complete" | "paused";
  pagesDone: number;
  pagesTotal: number;
  translationsDone: number;
  translationsTotal: number;
  detail: string;
  /** Provider rejection behind a waiting status; absent for an unusable agent. */
  waitReason?: "authentication" | "permission" | "billing";
  warning?: string;
  updatedAt: string;
  /** Background layout parsing of a book PDF; stays `complete` when done. */
  bookLayout?: {
    status: "queued" | "running" | "failed" | "complete";
    pagesDone: number;
    pagesTotal: number;
  };
}
export interface PDFBlock {
  /** Extracted text with layout sub- and superscript markers. */
  mathText?: string;
  id: string;
  page: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  text: string;
  /** This page has text recognized from its scanned image. */
  ocr?: boolean;
  /** Recognized lines in reading order; bounds are relative to the displayed page. */
  ocrLines?: { text: string; bounds: PDFBlock["bounds"] }[];
  image?: string;
  caption?: string;
}
export interface EPUBReadingBlock {
  image?: string;
  id: string;
  label: string;
  text: string;
  location: EPUBLocation;
}
export interface TranslationSentence {
  paragraphStart?: boolean;
  /** Ordered slices of the extracted PDF text. Offsets are UTF-16, end exclusive. */
  parts?: {
    blockId: string;
    sourceHash: string;
    page: number;
    text: string;
    start: number;
    end: number;
  }[];
  /** The model's sentence; it may repair PDF extraction errors. */
  source: string;
  target: string;
  /** Extracted text the sentence covers, when it differs from `source`. */
  anchor?: string;
}
/** Text used to find a sentence in the PDF text layer. */
export function sentenceAnchor(sentence: TranslationSentence): string {
  return sentence.anchor || sentence.source;
}
export interface TranslationBlock {
  group?: { generation: string; members: string[] };
  blockId: string;
  sourceHash: string;
  /** idle: a book paragraph nobody has requested yet. */
  status: "idle" | "pending" | "running" | "complete" | "failed";
  sentences: TranslationSentence[];
  formulaMarkdown?: string;
  /** Table image converted to Markdown; only on PDF table blocks. */
  table?: TableConversion;
  error?: string;
}
/**
 * A captioned table's record status tracks its caption translation, so the
 * conversion keeps its own `status`/`error`; a captionless table uses the
 * record's. An empty status is a conversion nobody requested yet.
 */
export interface TableConversion {
  source: string;
  status?: "" | "idle" | "pending" | "running" | "complete" | "failed";
  error?: string;
  /** Set only once the conversion completed. */
  markdown?: string;
}
export interface AICapability {
  /** Observed time to first reasoning or text output, excluding catalog lookup. */
  textFirstOutputMs?: number;
  visionFirstOutputMs?: number;
  tools?: "passed" | "unsupported" | "failed";
  toolSchemaVersion?: string;
  toolError?: string;
  pendingVision?: boolean;
  text: boolean;
  vision: boolean;
  checkedAt: string;
  error?: string;
}
export interface APIConnection {
  /** openai is Chat Completions. "auto" only appears in configurations saved before the explicit choice. */
  protocol?: "openai" | "responses" | "anthropic" | "gemini" | "auto";
  url: string;
  model: string;
  key?: string;
  hasKey: boolean;
}
export interface APIProfile extends Omit<APIConnection, "model"> {
  id: string;
  name: string;
}
export type ReasoningEffort = "low" | "medium" | "high" | "max";

export interface WebSearchConfig {
  /**
   * Public services first. Auto never uses a saved key; DeepSeek and Keenable
   * are last resorts only with a key. Off disables search and page fetches.
   * Legacy "" migrates to auto on read and means off on write.
   */
  provider: "" | "auto" | "off" | "deepseek" | "keenable";
  url: string;
  key?: string;
  hasKey: boolean;
}

export interface AIConfig {
  /** Omission selects automatic public search without a custom fallback. */
  webSearch?: WebSearchConfig;
  primary: string;
  models: Record<string, string>;
  efforts?: Record<string, Record<string, ReasoningEffort>>;
  translationModels?: Record<string, string>;
  translationEfforts?: Record<string, Record<string, ReasoningEffort>>;
  readingLevelModels?: Record<string, string>;
  readingLevelEfforts?: Record<string, Record<string, ReasoningEffort>>;
  /** Translation style and terminology preferences. Empty uses the default. */
  translationPrompt?: string;
  /** Image-input model of the "api" agent; other agents use their chat model. */
  visionModels?: Record<string, string>;
  visionEfforts?: Record<string, Record<string, ReasoningEffort>>;
  /** Model IDs the user added beside the API endpoint's /models list. */
  apiModels?: string[];
  /** API models kept in the list but never chosen or recommended. */
  apiDisabledModels?: string[];
  /** Named connections; model settings are not stored with a profile. */
  apiProfiles?: APIProfile[];
  activeAPIProfile?: string;
  /** Active connection mirrored by the server. Its models are chosen per task above. */
  api: APIConnection;
  textAPI: APIConnection;
  imageAPI: APIConnection;
  capabilities: Record<string, AICapability>;
}
export interface AgentModel {
  contextWindow?: number;
  maxOutputTokens?: number;
  effortInfo?: {
    mode: "levels" | "budget" | "fixed" | "unknown";
    note: string;
    mappings?: Partial<Record<ReasoningEffort, string>>;
  };
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  aliases?: string[];
  recommendedFor?: ModelTask[];
  /** API agent: a model ID the user added. */
  custom?: boolean;
  /** API agent: the user disabled this model. */
  disabled?: boolean;
  /** API agent: this model's own check result. */
  capability?: AICapability;
}
/** "vision" is the API agent's image-input model. */
export type ModelTask = "chat" | "translation" | "vision";

export { isPDFPageDecoration } from "./pdf-content";

export { pdfFontAscent } from "./pdf-text";

export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  reasoningOutputTokens: number | null;
}
export interface ModelTokens {
  model: string;
  tokens: TokenCounts | null;
}
export interface UsageCall {
  id: string;
  stage: string;
  target: string;
  provider: string;
  startedAt: string;
  finishedAt?: string;
  status: string;
  models: ModelTokens[];
}
export interface UsageGroup {
  stage: string;
  provider: string;
  model: string;
  calls: number;
  unknownCalls: number;
  tokens: TokenCounts;
}
export interface ProcessingUsage {
  historyComplete: boolean;
  total: TokenCounts;
  calls: UsageCall[];
  groups: UsageGroup[];
  stages: { stage: string; durationMs: number }[];
  unknownCalls: number;
  failedCalls: number;
  partialCalls: number;
  elapsedMs: number;
}

export interface EPUBChapter {
  href: string;
  title: string;
  index: number;
  characters: number;
  blocks: EPUBReadingBlock[];
}
export interface EPUBChapterLink {
  href: string;
  title: string;
  children?: EPUBChapterLink[];
}
export interface EPUBChapters {
  chapters: EPUBChapter[];
  toc: EPUBChapterLink[] | null;
}

export interface OverviewContent {
  summary: string;
  findings: { text: string; blockIds: string[] }[];
  limitations: { text: string; blockIds: string[] }[];
  terms: string[];
}
export interface OverviewSection {
  key: string;
  title: string;
  firstBlockId: string;
  lastBlockId: string;
  location: DocumentLocation;
  passageCount: number;
  content: OverviewContent;
}
export type OverviewStatus =
  | "missing"
  | "queued"
  | "running"
  | "waiting"
  | "complete"
  | "partial"
  | "failed"
  | "canceled"
  | "stale";
export interface OverviewJob {
  documentId: string;
  status: OverviewStatus;
  error?: string;
  compiledPassages: number;
  totalPassages: number;
}
export interface DocumentOverview extends OverviewJob {
  stale: boolean;
  sources?: { blockId: string; label: string; location: DocumentLocation }[];
  corpusRevision: string;
  compilerVersion: string;
  content?: OverviewContent;
  sections: OverviewSection[];
  coverage: {
    status: string;
    totalUnits: number;
    searchableUnits: number;
    missingRanges: string[];
    warnings: string[];
  };
  updatedAt: string;
}
export type {
  ProxySettings,
  ProxySettingsState,
  ProxyCheckResult,
} from "./proxy-settings";
export type { UpdateProgress } from "./update-progress";
export type { CommandLineStatus } from "./command-line";

export interface ChatRunInstruction {
  id: string;
  text: string;
  status: "queued" | "applied" | "not-applied";
  createdAt?: string;
}

export interface ChatRun {
  id: string;
  sessionId: string;
  /** The original question's document, including on continuation. */
  documentId: string;
  userMessageId: string;
  provider: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  error?: string;
  resumable?: boolean;
  startedAt: string;
  finishedAt?: string;
  instructions?: ChatRunInstruction[];
  approvalPolicy?: "each";
  stoppedOutput?: {
    content?: string;
    reasoning?: string;
    tools?: ToolActivity[];
    workTimeline?: WorkTimelinePart[];
  };
}
export type WorkPermission = "read-only" | "workspace-write" | "default" | "full-access";
export interface DocumentChatSession {
  workDirectory?: string;
  workPermission?: WorkPermission;
  workExtensions?: boolean;
  id: string;
  /** Historical origin, not the document for the next question. */
  documentId: string;
  /** Associations for filtering the session list, not a tool scope. */
  relatedDocumentIds?: string[];
  title: string;
  provider: string;
  createdAt: string;
  updatedAt: string;
  pinned?: boolean;
  automation?: boolean;
  hasMessages?: boolean;
  latestRun?: ChatRun;
}

export interface WorkbenchArtifact {
  id: string;
  title: string;
  kind: "markdown" | "file";
  source: "manual" | "agent" | "automation";
  createdAt: string;
  sessionId: string;
  messageId?: string;
  chatRunId?: string;
  automationId?: string;
  automationRunId?: string;
  workspaceId?: string;
  workspaceName?: string;
  sessionTitle?: string;
  filename?: string;
  mediaType?: string;
  size?: number;
}

export interface WorkbenchArtifactDetail extends WorkbenchArtifact {
  content?: string;
  revision?: string;
  resources?: LibraryResourceRef[];
  available: boolean;
  changed?: boolean;
  savedCopy?: boolean;
}

export interface WorkbenchAutomationRule {
  kind: "once" | "daily" | "weekly" | "monthly" | "paper-import";
  timeZone: string;
  at?: string;
  time?: string;
  weekdays?: number[];
  dayOfMonth?: number;
}

export interface WorkbenchAutomationInput {
  name: string;
  prompt: string;
  workspaceId?: string;
  provider: string;
  model?: string;
  libraries: LibraryMode[];
  documentIds?: string[];
  target: "reuse" | "new";
  rule: WorkbenchAutomationRule;
}

export interface WorkbenchAutomationRun {
  id: string;
  automationId: string;
  sessionId?: string;
  chatRunId?: string;
  userMessageId?: string;
  status: "queued" | "running" | "completed" | "failed" | "interrupted";
  trigger: "schedule" | "manual" | "paper-import";
  scheduledAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

export interface WorkbenchAutomation extends WorkbenchAutomationInput {
  id: string;
  status: "enabled" | "paused" | "ended" | "deleted";
  createdAt: string;
  updatedAt: string;
  nextAt?: string;
  sessionId?: string;
  lastRun?: WorkbenchAutomationRun;
}
