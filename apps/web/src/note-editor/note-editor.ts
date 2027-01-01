import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
  indentWithTab,
} from "@codemirror/commands";
import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  searchKeymap,
  setSearchQuery,
} from "@codemirror/search";
import {
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  keymap,
  placeholder as placeholderText,
  type ViewUpdate,
} from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { t } from "../i18n";
import {
  pastedNoteImages,
  type NoteImageRequest,
  type NoteInsertionPoint,
} from "../note-images";
import { noteMarkdown } from "./note-markdown";
import {
  livePreview,
  noteEditorHost,
  refreshPreview,
  type LivePreviewProbe,
  type NoteEditorHost,
} from "./live-preview";
import {
  clearFormat,
  continueMarkup,
  currentBlock,
  insertBlock,
  insertLink,
  setBlock,
  setColor,
  tableTemplate,
  toggleInline,
  wrapTag,
} from "./note-commands";
import type { NoteAction, NoteRect } from "./note-actions";
import { Compartment } from "@codemirror/state";
import "./note-editor.css";

/** The smallest single replacement that turns `from` into `to`. */
export function textChange(from: string, to: string) {
  if (from === to) return null;
  let start = 0;
  const limit = Math.min(from.length, to.length);
  while (start < limit && from.charCodeAt(start) === to.charCodeAt(start))
    start++;
  let end = 0;
  while (
    end < limit - start &&
    from.charCodeAt(from.length - 1 - end) ===
      to.charCodeAt(to.length - 1 - end)
  )
    end++;
  return {
    from: start,
    to: from.length - end,
    insert: to.slice(start, to.length - end),
  };
}

/** An open slash menu: the `/` position and what was typed after it. */
export interface SlashState {
  from: number;
  query: string;
}

export interface NoteEditorOptions {
  ariaLabel?: string;
  placeholder?: string;
  probe?: LivePreviewProbe;
  onOpenImage?: (request: NoteImageRequest) => void;
  /** Receives pasted image files and where their Markdown belongs. */
  onPasteImages?: (files: File[], point: NoteInsertionPoint) => void;
  /** ⌘/Ctrl+click on a link; the editor itself never navigates. */
  onOpenLink?: (url: string) => void;
  /** Every view update, for toolbars that follow the selection. */
  onUpdate?: (update: ViewUpdate) => void;
  onSlash?: (slash: SlashState | null) => void;
  /** Keys while the slash menu is open; true when handled. */
  onSlashKey?: (key: "up" | "down" | "enter" | "escape") => boolean;
  /** The search panel's host element, or null when it closes. */
  onSearchPanel?: (dom: HTMLElement | null) => void;
  /** ⌘⇧C: insert a citation. */
  onCite?: () => void;
}

const insertions = new Set<NoteAction["type"]>([
  "table",
  "math",
  "rule",
  "block-markdown",
  "text",
  "link",
]);

const slashTrigger = /(^|\s)\/([^\s/]{0,16})$/;

function slashAt(state: EditorState, from: number): SlashState | null {
  const range = state.selection.main;
  if (!range.empty || range.head <= from) return null;
  if (state.sliceDoc(from, from + 1) !== "/") return null;
  const line = state.doc.lineAt(from);
  if (range.head > line.to) return null;
  const typed = state.sliceDoc(from, range.head);
  const match = slashTrigger.exec(state.sliceDoc(line.from, range.head));
  if (!match || `/${match[2]}` !== typed) return null;
  return { from, query: match[2] ?? "" };
}

/** Code spans, fences and formulas take `/` literally. */
function inCode(state: EditorState, pos: number) {
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null =
      syntaxTree(state).resolveInner(pos, -1);
    node;
    node = node.parent
  )
    if (/^(InlineCode|FencedCode|CodeBlock|InlineMath|BlockMath)$/.test(node.name))
      return true;
  return false;
}

/**
 * Where an image goes when the caret is in code or math: after an inline
 * span, or as a new paragraph after a fenced code or `$$` block, so its
 * Markdown is never read as code or formula text.
 */
function outsideCode(state: EditorState, pos: number) {
  let inline: number | null = null;
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null =
      syntaxTree(state).resolveInner(pos, -1);
    node;
    node = node.parent
  ) {
    if (/^(FencedCode|CodeBlock|BlockMath)$/.test(node.name))
      return { pos: node.to, block: true };
    if (inline === null && /^(InlineCode|InlineMath)$/.test(node.name))
      inline = node.to;
  }
  return { pos: inline ?? pos, block: false };
}

/**
 * The CodeMirror 6 live-preview note editor. The document is the Markdown
 * text itself: loading never rewrites it, and edits change only what the
 * user typed.
 */
export function createNoteEditor(
  host: HTMLElement,
  markdown: string | (() => string),
  onChange: (markdown: string) => void,
  options: NoteEditorOptions = {},
) {
  const {
    ariaLabel = t("编辑论文笔记"),
    placeholder,
    probe,
  } = options;
  const external = Transaction.userEvent.of("note.external");
  const hostConfig = new Compartment();
  host.classList.add("note-editor");
  const doc = typeof markdown === "function" ? markdown() : markdown;
  // Pending paste positions follow every later edit until their upload lands.
  const points = new Set<{ pos: number; length: number }>();
  let slash: SlashState | null = null;
  const setSlash = (next: SlashState | null) => {
    if (next?.from === slash?.from && next?.query === slash?.query) return;
    slash = next;
    options.onSlash?.(next);
  };
  const slashKey = (key: "up" | "down" | "enter" | "escape") => () => {
    if (!slash) return false;
    if (key === "escape") {
      setSlash(null);
      return true;
    }
    return options.onSlashKey?.(key) ?? false;
  };
  const extensions: Extension[] = [
    // CodeMirror splits on any line break and joins with "\n". Keep a
    // note written with CRLF throughout in CRLF; mixed line breaks cannot
    // be kept and become "\n" on the first edit.
    doc.includes("\r\n") && !/(^|[^\r])\n/.test(doc)
      ? EditorState.lineSeparator.of("\r\n")
      : [],
    history(),
    drawSelection(),
    EditorState.allowMultipleSelections.of(false),
    Prec.highest(
      keymap.of([
        { key: "ArrowUp", run: slashKey("up") },
        { key: "ArrowDown", run: slashKey("down") },
        { key: "Enter", run: slashKey("enter") },
        { key: "Tab", run: slashKey("enter") },
        { key: "Escape", run: slashKey("escape") },
      ]),
    ),
    keymap.of([
      { key: "Mod-b", run: (view) => toggleInline(view, "bold") },
      { key: "Mod-i", run: (view) => toggleInline(view, "italic") },
      { key: "Mod-Shift-x", run: (view) => toggleInline(view, "strike") },
      { key: "Mod-e", run: (view) => toggleInline(view, "code") },
      { key: "Mod-Shift-h", run: (view) => toggleInline(view, "highlight") },
      { key: "Mod-Shift-k", run: insertLink },
      { key: "Mod-Alt-0", run: (view) => setBlock(view, "paragraph") },
      { key: "Mod-Alt-1", run: (view) => setBlock(view, "h1") },
      { key: "Mod-Alt-2", run: (view) => setBlock(view, "h2") },
      { key: "Mod-Alt-3", run: (view) => setBlock(view, "h3") },
      { key: "Mod-\\", run: clearFormat },
      {
        key: "Mod-Shift-c",
        run: () => {
          if (!options.onCite) return false;
          options.onCite();
          return true;
        },
      },
      { key: "Enter", run: continueMarkup },
      ...searchKeymap.filter(
        (binding) => binding.key !== "Mod-Shift-l" && binding.key !== "Mod-d",
      ),
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    search({
      top: true,
      createPanel: () => {
        const dom = document.createElement("div");
        dom.className = "note-search-host";
        return {
          dom,
          mount: () => options.onSearchPanel?.(dom),
          destroy: () => options.onSearchPanel?.(null),
        };
      },
    }),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      "aria-label": ariaLabel,
      "aria-multiline": "true",
      role: "textbox",
      spellcheck: "false",
    }),
    placeholder ? placeholderText(placeholder) : [],
    noteMarkdown,
    hostConfig.of(
      noteEditorHost.of({ openImage: options.onOpenImage }),
    ),
    livePreview(probe),
    EditorView.domEventHandlers({
      paste(event, view) {
        if (!options.onPasteImages) return false;
        const files = pastedNoteImages(event.clipboardData);
        if (!files.length) return false;
        event.preventDefault();
        options.onPasteImages(files, insertionPoint(view));
        return true;
      },
      mousedown(event, view) {
        if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        const url = linkAt(view.state, pos);
        if (!url) return false;
        event.preventDefault();
        options.onOpenLink?.(url);
        return true;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        for (const point of points) {
          const end = update.changes.mapPos(point.pos + point.length, 1);
          point.pos = update.changes.mapPos(point.pos, -1);
          point.length = Math.max(0, end - point.pos);
        }
        if (
          !update.transactions.every((tr) => tr.isUserEvent("note.external"))
        )
          onChange(update.state.sliceDoc());
      }
      // The slash menu opens only on a typed `/`, never during IME input.
      if (update.docChanged || update.selectionSet) {
        const typed = update.transactions.find(
          (tr) =>
            tr.isUserEvent("input.type") &&
            !tr.isUserEvent("input.type.compose"),
        );
        let next = slash
          ? slashAt(update.state, update.changes.mapPos(slash.from))
          : null;
        if (!next && typed && !update.view.composing) {
          const head = update.state.selection.main.head;
          const candidate = slashAt(update.state, head - 1);
          if (candidate && !inCode(update.state, head - 1)) next = candidate;
        }
        setSlash(next);
      }
      if (update.focusChanged && !update.view.hasFocus) setSlash(null);
      options.onUpdate?.(update);
    }),
  ];
  /**
   * The selection as a place for content that arrives later (an upload).
   * It follows every edit; selected text is replaced only if unchanged.
   */
  function insertionPoint(view: EditorView): NoteInsertionPoint {
    const range = view.state.selection.main;
    // An image never lands inside code or math.
    const { pos, block } = outsideCode(view.state, range.from);
    const point = {
      pos,
      length: pos === range.from ? range.to - range.from : 0,
    };
    const selected = view.state.sliceDoc(pos, pos + point.length);
    points.add(point);
    return {
      insert(markdown) {
        if (!points.delete(point) || !view.dom.isConnected) return false;
        const at = Math.min(point.pos, view.state.doc.length);
        const end =
          point.length &&
          view.state.sliceDoc(at, at + point.length) === selected
            ? at + point.length
            : at;
        const doc = view.state.doc;
        const insert = block
          ? `\n\n${markdown}${at < doc.length ? "\n" : ""}`
          : markdown;
        view.dispatch({
          changes: { from: at, to: end, insert },
          userEvent: "input.paste",
        });
        return true;
      },
      release: () => points.delete(point),
    };
  }
  const view = new EditorView({
    parent: host,
    state: EditorState.create({ doc, extensions }),
  });
  // Insertions from outside go to the caret only once the user placed one.
  let placed = false;
  view.contentDOM.addEventListener("focus", () => {
    placed = true;
  });
  const rect = (pos: number, side: -1 | 1 = 1): NoteRect | null => {
    try {
      return view.coordsAtPos(pos, side);
    } catch {
      // Layout is unavailable (hidden, or a DOM without geometry).
      return null;
    }
  };
  return {
    view,
    exec(action: NoteAction) {
      // A toolbar insert into a note the user has not clicked into goes to
      // the end, not before the first line.
      if (!placed && insertions.has(action.type))
        view.dispatch({
          selection: EditorSelection.cursor(view.state.doc.length),
        });
      switch (action.type) {
        case "inline":
          toggleInline(view, action.format);
          break;
        case "block":
          setBlock(view, action.format);
          break;
        case "color":
          setColor(view, action.kind, action.color);
          break;
        case "clear":
          clearFormat(view);
          break;
        case "link":
          insertLink(view);
          break;
        case "tag":
          wrapTag(view, action.tag);
          break;
        case "table":
          insertBlock(view, tableTemplate, 2);
          break;
        case "math":
          insertBlock(view, "$$\n\n$$", 3);
          break;
        case "rule":
          insertBlock(view, "---");
          break;
        case "block-markdown":
          insertBlock(view, action.markdown, undefined, true, true);
          break;
        case "text":
          view.dispatch(
            view.state.replaceSelection(action.markdown),
            { userEvent: "input.insert", scrollIntoView: true },
          );
          break;
      }
      view.focus();
    },
    /**
     * A block from outside the editor, such as a citation from the reader:
     * at the caret once the user has placed one, else at the end. Only
     * an explicit template insertion returns focus to the editor.
     */
    insertExternal(markdown: string, template = false) {
      if (!placed)
        view.dispatch({
          selection: EditorSelection.cursor(view.state.doc.length),
        });
      if (template) {
        // Preserve selections and surrounding whitespace, including Markdown
        // hard breaks. A template is one undo step even next to typed input.
        const from = view.state.selection.main.head;
        const insert = view.state.toText(markdown);
        view.dispatch({
          changes: { from, insert },
          selection: EditorSelection.cursor(from + insert.length),
          annotations: isolateHistory.of("full"),
          userEvent: "input.insert",
          scrollIntoView: true,
        });
        view.focus();
        return;
      }
      insertBlock(view, markdown, undefined, false, true);
    },
    /** The block type at the caret and whether text is selected. */
    snapshot: () => ({
      block: currentBlock(view.state),
      empty: view.state.selection.main.empty,
    }),
    /** Screen box of the selection, or null when it is off screen. */
    selectionRect(): NoteRect | null {
      const { from, to } = view.state.selection.main;
      const start = rect(from, 1);
      const end = rect(to, -1);
      if (!start || !end) return null;
      return {
        left: Math.min(start.left, end.left),
        right: Math.max(start.right, end.right),
        top: Math.min(start.top, end.top),
        bottom: Math.max(start.bottom, end.bottom),
      };
    },
    caretRect: (pos?: number) => rect(pos ?? view.state.selection.main.head),
    insertionPoint: () => insertionPoint(view),
    markdown: () => view.state.sliceDoc(),
    search: {
      query: () => getSearchQuery(view.state),
      set(search: string, replace: string, caseSensitive = false) {
        view.dispatch({
          effects: setSearchQuery.of(
            new SearchQuery({ search, replace, caseSensitive }),
          ),
        });
      },
      /** Matches of `search`, capped for very large notes. */
      count(search: string, limit = 999) {
        const query = new SearchQuery({ search });
        if (!query.valid) return 0;
        const cursor = query.getCursor(view.state);
        let count = 0;
        while (count <= limit && !cursor.next().done) count++;
        return count;
      },
      next: () => findNext(view),
      previous: () => findPrevious(view),
      replace: () => replaceNext(view),
      replaceAll: () => replaceAll(view),
      close: () => {
        closeSearchPanel(view);
        view.focus();
      },
    },
    /** Replaces the text from outside (another editor, a reload). */
    setMarkdown(value: string) {
      const change = textChange(view.state.sliceDoc(), value);
      if (!change) return;
      view.dispatch({
        changes: change,
        // An outside replacement is a new undo baseline: undo must never
        // restore an obsolete draft over another editor's changes.
        annotations: [external, Transaction.addToHistory.of(false)],
      });
    },
    /** Updates host callbacks (citation lookups) and redraws chips. */
    setHost(next: NoteEditorHost) {
      view.dispatch({
        effects: [
          hostConfig.reconfigure(
            noteEditorHost.of({ openImage: options.onOpenImage, ...next }),
          ),
          refreshPreview.of(null),
        ],
      });
    },
    /** Replaces the open slash command (`/query`) with nothing. */
    takeSlash() {
      const current = slash;
      setSlash(null);
      if (!current) return;
      const end = current.from + 1 + current.query.length;
      if (view.state.sliceDoc(current.from, end) !== `/${current.query}`) return;
      view.dispatch({
        changes: { from: current.from, to: end },
        selection: EditorSelection.cursor(current.from),
        userEvent: "delete",
      });
    },
    openSearch: () => openSearchPanel(view),
    focus: () => view.focus(),
    destroy: async () => view.destroy(),
  };
}

export type NoteEditorInstance = ReturnType<typeof createNoteEditor>;

/** The link destination under `pos`, for ⌘/Ctrl+click. */
function linkAt(state: EditorState, pos: number) {
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null =
      syntaxTree(state).resolveInner(pos, 1);
    node;
    node = node.parent
  ) {
    if (node.name === "URL" && node.parent?.name !== "Image")
      return state.sliceDoc(node.from, node.to);
    if (node.name === "Link") {
      const url = node.getChild("URL");
      return url ? state.sliceDoc(url.from, url.to) : null;
    }
  }
  return null;
}
