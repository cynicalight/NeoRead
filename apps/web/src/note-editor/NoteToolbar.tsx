import { t } from "../i18n";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  ALargeSmall,
  Baseline,
  Bold,
  ChevronDown,
  ChevronUp,
  Code,
  Copy,
  Ellipsis,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Pilcrow,
  Quote,
  RemoveFormatting,
  Replace,
  Search,
  Sigma,
  SquareCode,
  Strikethrough,
  Subscript,
  Superscript,
  Table2,
  TextQuote,
  Underline,
  X,
  type LucideProps,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { copyText } from "../chat/clipboard";
import type { NoteCitationInfo, NoteCitationSource } from "./note-citations";
import { highlightColors } from "../annotations";
import { noteColorName } from "./note-html";
import "./note-toolbar.css";
import type {
  BlockFormat,
  NoteAction,
  NoteRect,
} from "./note-actions";
import type { NoteEditorInstance, SlashState } from "./note-editor";
import {
  shortcutLabel,
  slashCommands,
  type NoteToolbarContext,
} from "./note-toolbar-model";

type Icon = ComponentType<LucideProps>;

const keepFocus = (event: { preventDefault: () => void }) =>
  event.preventDefault();

function ToolButton({
  label,
  shortcut,
  icon: IconComponent,
  onClick,
  disabled,
  render,
  pressed,
}: {
  label: string;
  shortcut?: string[];
  icon: Icon;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  /** A trigger element (menu, popover) to compose with the button. */
  render?: (button: ReactElement) => ReactElement;
  pressed?: boolean;
}) {
  const button = (
    <Button
      variant="ghost"
      size="icon-sm"
      className="note-tool rounded-full"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onMouseDown={keepFocus}
      onClick={onClick}
    />
  );
  return (
    <Tooltip>
      <TooltipTrigger render={render ? render(button) : button}>
        <IconComponent />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut && (
          <span className="note-tool-shortcut">{shortcutLabel(shortcut)}</span>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

const blocks = (): {
  format: BlockFormat;
  label: string;
  icon: Icon;
  shortcut?: string[];
}[] => [
  { format: "paragraph", label: t("正文"), icon: Pilcrow, shortcut: ["Mod", "Alt", "0"] },
  { format: "h1", label: t("标题 1"), icon: Heading1, shortcut: ["Mod", "Alt", "1"] },
  { format: "h2", label: t("标题 2"), icon: Heading2, shortcut: ["Mod", "Alt", "2"] },
  { format: "h3", label: t("标题 3"), icon: Heading3, shortcut: ["Mod", "Alt", "3"] },
  { format: "bullet", label: t("无序列表"), icon: List },
  { format: "ordered", label: t("有序列表"), icon: ListOrdered },
  { format: "task", label: t("任务列表"), icon: ListTodo },
  { format: "quote", label: t("引用块"), icon: Quote },
  { format: "code", label: t("代码块"), icon: SquareCode },
];

const textColorKey = "neoread.note.text-color";
function lastTextColor() {
  try {
    const value = localStorage.getItem(textColorKey) ?? "";
    if (highlightColors.some((color) => color.value === value)) return value;
  } catch {
    // Storage may be unavailable; the default still works.
  }
  return "#e8746b";
}

/** Text color and highlight swatches: the reader's four highlight colors. */
function ColorPanel({
  exec,
  onDone,
}: {
  exec: (action: NoteAction) => void;
  onDone: () => void;
}) {
  const row = (kind: "text" | "highlight") => (
    <div className="note-color-row" role="group" aria-label={kind === "text" ? t("文字颜色") : t("高亮")}>
      <button
        type="button"
        className="note-swatch"
        data-none=""
        aria-label={kind === "text" ? t("清除文字颜色") : t("清除高亮")}
        onMouseDown={keepFocus}
        onClick={() => {
          exec({ type: "color", kind, color: null });
          onDone();
        }}
      />
      {highlightColors.map((color) => (
        <button
          key={color.value}
          type="button"
          className="note-swatch"
          data-kind={kind}
          data-swatch={noteColorName(color.value)}
          aria-label={color.label}
          onMouseDown={keepFocus}
          onClick={() => {
            if (kind === "text")
              try {
                localStorage.setItem(textColorKey, color.value);
              } catch {
                // Remembering the color is a convenience only.
              }
            exec({ type: "color", kind, color: color.value });
            onDone();
          }}
        />
      ))}
    </div>
  );
  return (
    <>
      <p className="note-color-label">{t("文字颜色")}</p>
      {row("text")}
      <p className="note-color-label">{t("高亮")}</p>
      {row("highlight")}
    </>
  );
}

function ColorButton({
  exec,
  disabled,
}: {
  exec: (action: NoteAction) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ToolButton
        label={t("文字颜色")}
        icon={(props) => (
          <span
            className="note-color-icon"
            data-swatch={noteColorName(lastTextColor())}
          >
            <Baseline {...props} />
          </span>
        )}
        disabled={disabled}
        render={(button) => <PopoverTrigger render={button} />}
      />
      <PopoverContent
        className="note-color-popover w-auto"
        data-note-editor-popup=""
        data-annotation-preview=""
        initialFocus={false}
        finalFocus={false}
        side="bottom"
        align="start"
      >
        <ColorPanel exec={exec} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** The format toolbar above full-size editors, in Zotero's order. */
export function NoteFormatToolbar({
  editor,
  block,
  disabled,
  context,
  exec,
  onImage,
  onCite,
}: {
  editor: NoteEditorInstance | null;
  block: BlockFormat;
  disabled: boolean;
  context: NoteToolbarContext;
  exec: (action: NoteAction) => void;
  onImage: () => void;
  /** Opens the citation picker under the toolbar button. */
  onCite?: (anchor: NoteRect) => void;
}) {
  return (
    <div
      className="note-format-toolbar"
      role="toolbar"
      aria-label={t("格式")}
    >
      <DropdownMenu>
        <ToolButton
          label={t("文本样式")}
          icon={ALargeSmall}
          disabled={disabled}
          render={(button) => <DropdownMenuTrigger render={button} />}
        />
        <DropdownMenuContent
          className="note-menu w-auto"
          data-note-editor-popup=""
          finalFocus={false}
        >
          {blocks().map((item) => (
            <DropdownMenuItem
              key={item.format}
              data-current={item.format === block ? "" : undefined}
              className={`note-block-${item.format}`}
              onClick={() => exec({ type: "block", format: item.format })}
            >
              <item.icon />
              {item.label}
              {item.shortcut && (
                <DropdownMenuShortcut>
                  {shortcutLabel(item.shortcut)}
                </DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <ColorButton exec={exec} disabled={disabled} />
      <ToolButton
        label={t("高亮")}
        shortcut={["Mod", "Shift", "H"]}
        icon={Highlighter}
        disabled={disabled}
        onClick={() => exec({ type: "inline", format: "highlight" })}
      />
      <ToolButton
        label={t("清除格式")}
        shortcut={["Mod", "\\"]}
        icon={RemoveFormatting}
        disabled={disabled}
        onClick={() => exec({ type: "clear" })}
      />
      <span className="note-tool-separator" aria-hidden="true" />
      <ToolButton
        label={t("链接")}
        shortcut={["Mod", "Shift", "K"]}
        icon={Link}
        disabled={disabled}
        onClick={() => exec({ type: "link" })}
      />
      {context.canCite && onCite && (
        <ToolButton
          label={t("插入引用")}
          shortcut={["Mod", "Shift", "C"]}
          icon={TextQuote}
          disabled={disabled}
          onClick={(event) =>
            onCite(event.currentTarget.getBoundingClientRect())
          }
        />
      )}
      <span className="note-tool-separator" aria-hidden="true" />
      <ToolButton
        label={t("查找和替换")}
        shortcut={["Mod", "F"]}
        icon={Search}
        disabled={disabled}
        onClick={() => editor?.openSearch()}
      />
      <DropdownMenu>
        <ToolButton
          label={t("更多")}
          icon={Ellipsis}
          disabled={disabled}
          render={(button) => <DropdownMenuTrigger render={button} />}
        />
        <DropdownMenuContent
          className="note-menu w-auto"
          data-note-editor-popup=""
          align="end"
          finalFocus={false}
        >
          <DropdownMenuItem onClick={() => exec({ type: "table" })}>
            <Table2 />
            {t("表格")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => exec({ type: "math" })}>
            <Sigma />
            {t("公式")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => exec({ type: "rule" })}>
            <Minus />
            {t("分割线")}
          </DropdownMenuItem>
          {context.canUpload && (
            <DropdownMenuItem onClick={onImage}>
              <ImagePlus />
              {t("图片")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => exec({ type: "tag", tag: "u" })}>
            <Underline />
            {t("下划线")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => exec({ type: "tag", tag: "sup" })}>
            <Superscript />
            {t("上标")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => exec({ type: "tag", tag: "sub" })}>
            <Subscript />
            {t("下标")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              if (!editor) return;
              void copyText(editor.markdown()).then(
                () => toast.success(t("已复制 Markdown")),
                () => toast.error(t("复制失败")),
              );
            }}
          >
            <Copy />
            {t("复制为 Markdown")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * Floating UI lives next to the editor: inside an open dialog or popover so
 * modal focus traps and outside-click handlers treat it as part of it.
 */
function floatingContainer(editor: NoteEditorInstance) {
  const popup = editor.view.dom.closest<HTMLElement>(
    '[data-slot="dialog-content"], [data-slot="popover-content"]',
  );
  if (!popup) return document.body;
  // A scrolling popover would clip the capsule at its edge; its positioner
  // still counts as inside for dismissal but never clips.
  return popup.dataset.slot === "popover-content" && popup.parentElement
    ? popup.parentElement
    : popup;
}

function placement(
  container: HTMLElement,
  anchor: NoteRect,
  size: { width: number; height: number },
  prefer: "above" | "below",
) {
  const box =
    container === document.body
      ? { left: -window.scrollX, top: -window.scrollY }
      : container.getBoundingClientRect();
  const gap = 8;
  // A dialog clips what it holds, so floating UI stays within it as well
  // as within the window.
  const clip =
    container.dataset.slot === "dialog-content"
      ? container.getBoundingClientRect()
      : null;
  const bounds = {
    left: Math.max(0, clip?.left ?? 0) + 8,
    top: Math.max(0, clip?.top ?? 0) + 8,
    right: Math.min(window.innerWidth, clip?.right ?? Infinity) - 8,
    bottom: Math.min(window.innerHeight, clip?.bottom ?? Infinity) - 8,
  };
  const center = (anchor.left + anchor.right) / 2;
  const left = Math.max(
    bounds.left,
    Math.min(center - size.width / 2, bounds.right - size.width),
  );
  const above = anchor.top - gap - size.height;
  const below = anchor.bottom + gap;
  const top =
    prefer === "above"
      ? above >= bounds.top
        ? above
        : below
      : below + size.height <= bounds.bottom
        ? below
        : Math.max(bounds.top, above);
  return {
    left: left - box.left + (container === document.body ? 0 : container.scrollLeft),
    top: top - box.top + (container === document.body ? 0 : container.scrollTop),
  };
}

function useFloating(
  editor: NoteEditorInstance,
  anchor: NoteRect | null,
  prefer: "above" | "below",
) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const container = floatingContainer(editor);
  const key = anchor
    ? `${anchor.left},${anchor.top},${anchor.right},${anchor.bottom}`
    : "";
  const latestAnchor = useRef(anchor);
  useLayoutEffect(() => {
    latestAnchor.current = anchor;
  });
  useLayoutEffect(() => {
    const current = latestAnchor.current;
    if (!current || !ref.current) {
      setPosition(undefined);
      return;
    }
    const { width, height } = ref.current.getBoundingClientRect();
    setPosition(placement(container, current, { width, height }, prefer));
  }, [key, container, prefer]);
  return { ref, position, container };
}

/** The capsule over selected text. */
export function NoteFloatingToolbar({
  editor,
  revision,
  exec,
  suppressed,
}: {
  editor: NoteEditorInstance;
  /** Changes with every selection or layout update. */
  revision: number;
  exec: (action: NoteAction) => void;
  suppressed: boolean;
}) {
  const [pointerDown, setPointerDown] = useState(false);
  const [scrolledAt, setScrolledAt] = useState(-1);
  const [colorOpen, setColorOpen] = useState(false);
  useEffect(() => {
    const dom = editor.view.dom;
    const down = () => setPointerDown(true);
    const up = () => setPointerDown(false);
    dom.addEventListener("mousedown", down);
    window.addEventListener("mouseup", up);
    return () => {
      dom.removeEventListener("mousedown", down);
      window.removeEventListener("mouseup", up);
    };
  }, [editor]);
  // Scrolling hides the capsule until the selection changes again.
  const latestRevision = useRef(revision);
  useLayoutEffect(() => {
    latestRevision.current = revision;
  });
  useEffect(() => {
    const hide = () => setScrolledAt(latestRevision.current);
    const scroller = editor.view.scrollDOM;
    const outer = editor.view.dom.closest(".paper-note-rich");
    scroller.addEventListener("scroll", hide, { passive: true });
    outer?.addEventListener("scroll", hide, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", hide);
      outer?.removeEventListener("scroll", hide);
    };
  }, [editor]);
  const view = editor.view;
  const visible =
    !suppressed &&
    !pointerDown &&
    scrolledAt !== revision &&
    (view.hasFocus || colorOpen) &&
    !view.state.selection.main.empty &&
    !view.composing;
  const anchor = visible ? editor.selectionRect() : null;
  const { ref, position, container } = useFloating(editor, anchor, "above");
  if (!anchor) return null;
  const tool = (
    label: string,
    icon: Icon,
    action: NoteAction,
    shortcut?: string[],
  ) => (
    <ToolButton
      key={label}
      label={label}
      icon={icon}
      shortcut={shortcut}
      onClick={() => exec(action)}
    />
  );
  return createPortal(
    <div
      ref={ref}
      className="selection-bar note-floating-toolbar"
      role="toolbar"
      aria-label={t("文字格式")}
      data-note-editor-popup=""
      data-annotation-preview=""
      style={{ ...position, visibility: position ? "visible" : "hidden" }}
      onMouseDown={keepFocus}
    >
      {tool(t("粗体"), Bold, { type: "inline", format: "bold" }, ["Mod", "B"])}
      {tool(t("斜体"), Italic, { type: "inline", format: "italic" }, ["Mod", "I"])}
      {tool(t("删除线"), Strikethrough, { type: "inline", format: "strike" }, ["Mod", "Shift", "X"])}
      {tool(t("行内代码"), Code, { type: "inline", format: "code" }, ["Mod", "E"])}
      <Popover open={colorOpen} onOpenChange={setColorOpen}>
        <ToolButton
          label={t("文字颜色")}
          icon={Baseline}
          render={(button) => <PopoverTrigger render={button} />}
        />
        <PopoverContent
          className="note-color-popover w-auto"
          data-note-editor-popup=""
          data-annotation-preview=""
          initialFocus={false}
          finalFocus={false}
          side="bottom"
        >
          <ColorPanel exec={exec} onDone={() => setColorOpen(false)} />
        </PopoverContent>
      </Popover>
      {tool(t("高亮"), Highlighter, { type: "inline", format: "highlight" }, ["Mod", "Shift", "H"])}
      {tool(t("链接"), Link, { type: "link" }, ["Mod", "Shift", "K"])}
      {tool(t("清除格式"), RemoveFormatting, { type: "clear" }, ["Mod", "\\"])}
    </div>,
    container,
  );
}

/** The `/` command menu at the caret. */
export function NoteSlashMenu({
  editor,
  slash,
  index,
  context,
  onIndexChange,
  onRun,
}: {
  editor: NoteEditorInstance;
  slash: SlashState;
  index: number;
  context: NoteToolbarContext;
  onIndexChange: (index: number) => void;
  onRun: (index: number) => void;
}) {
  const commands = slashCommands(slash.query, context);
  const anchor = editor.caretRect(slash.from);
  const { ref, position, container } = useFloating(editor, anchor, "below");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [index]);
  if (!anchor || !commands.length) return null;
  return createPortal(
    <div
      ref={ref}
      className="note-slash-menu"
      data-note-editor-popup=""
      data-annotation-preview=""
      style={{ ...position, visibility: position ? "visible" : "hidden" }}
    >
      <div
        ref={list}
        role="listbox"
        tabIndex={-1}
        aria-label={t("插入")}
        className="note-slash-list"
      >
        {commands.map((command, i) => (
          <button
            key={command.id}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={i === index}
            className="note-slash-item"
            onMouseDown={keepFocus}
            onMouseEnter={() => onIndexChange(i)}
            onClick={() => onRun(i)}
          >
            <command.icon aria-hidden="true" />
            {command.label}
          </button>
        ))}
      </div>
    </div>,
    container,
  );
}

/** Find and replace, in the editor's search panel slot. */
export function NoteSearchBar({
  editor,
  host,
}: {
  editor: NoteEditorInstance;
  host: HTMLElement;
}) {
  const [search, setSearch] = useState(() => {
    // Opening with a one-line selection searches for it.
    const { from, to } = editor.view.state.selection.main;
    const selected = editor.view.state.sliceDoc(from, to);
    return selected && !selected.includes("\n")
      ? selected
      : editor.search.query().search;
  });
  const [replace, setReplace] = useState(() => editor.search.query().replace);
  const [replacing, setReplacing] = useState(false);
  const count = search ? editor.search.count(search) : 0;
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [editor]);
  useEffect(() => {
    editor.search.set(search, replace);
  }, [editor, search, replace]);
  const keys = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      editor.search.close();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) editor.search.previous();
      else editor.search.next();
    }
  };
  return createPortal(
    <div className="note-search" role="search">
      <div className="note-search-row">
        <div className="note-search-field">
          <Search aria-hidden="true" />
          <Input
            ref={input}
            value={search}
            aria-label={t("查找")}
            placeholder={t("查找")}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={keys}
          />
          {search ? (
            <span className="note-search-count" aria-live="polite">
              {count > 999 ? "999+" : count}
            </span>
          ) : null}
        </div>
        <IconAction label={t("上一个")} onClick={() => editor.search.previous()}>
          <ChevronUp />
        </IconAction>
        <IconAction label={t("下一个")} onClick={() => editor.search.next()}>
          <ChevronDown />
        </IconAction>
        <IconAction
          label={t("替换")}
          pressed={replacing}
          onClick={() => setReplacing(!replacing)}
        >
          <Replace />
        </IconAction>
        <IconAction label={t("关闭查找")} onClick={() => editor.search.close()}>
          <X />
        </IconAction>
      </div>
      {replacing ? (
        <div className="note-search-row">
          <div className="note-search-field">
            <Input
              value={replace}
              aria-label={t("替换为")}
              placeholder={t("替换为")}
              onChange={(event) => setReplace(event.target.value)}
              onKeyDown={keys}
            />
          </div>
          <Button
            size="xs"
            variant="ghost"
            className="rounded-full"
            onClick={() => editor.search.replace()}
          >
            {t("替换")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="rounded-full"
            onClick={() => editor.search.replaceAll()}
          >
            {t("全部替换")}
          </Button>
        </div>
      ) : null}
    </div>,
    host,
  );
}

function IconAction({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            className="rounded-full"
            aria-label={label}
            aria-pressed={pressed}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Annotations of this document to cite, searchable, keyboard driven. */
export function NoteCitePicker({
  editor,
  source,
  anchor,
  onClose,
}: {
  editor: NoteEditorInstance;
  source: NoteCitationSource;
  anchor: NoteRect;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [chipOnly, setChipOnly] = useState(false);
  const { ref, position, container } = useFloating(editor, anchor, "below");
  const list = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  // Hidden until positioned, and hidden elements cannot take focus.
  const placed = !!position;
  useEffect(() => {
    if (placed) searchInput.current?.focus();
  }, [placed]);
  const needle = query.trim().toLocaleLowerCase();
  const items = needle
    ? source.items.filter((item) =>
        [item.quote, item.note, item.place].some((text) =>
          text.toLocaleLowerCase().includes(needle),
        ),
      )
    : source.items;
  const current = Math.min(index, Math.max(items.length - 1, 0));
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const latestClose = useRef(onClose);
  useLayoutEffect(() => {
    latestClose.current = onClose;
  });
  useEffect(() => {
    // A press anywhere outside closes the picker and leaves the note as is.
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !ref.current?.contains(event.target)
      )
        latestClose.current();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [ref]);
  const cite = (id: string) => {
    const markdown = source.markdown(id, chipOnly);
    onClose();
    editor.exec(
      chipOnly
        ? { type: "text", markdown }
        : { type: "block-markdown", markdown },
    );
  };
  const keys = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!items.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setIndex((current + step + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = items[current];
      if (item) cite(item.id);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      editor.focus();
    }
  };
  return createPortal(
    <div
      ref={ref}
      className="note-cite-picker"
      data-note-editor-popup=""
      data-annotation-preview=""
      style={{ ...position, visibility: position ? "visible" : "hidden" }}
    >
      <div className="note-search-field">
        <Search aria-hidden="true" />
        <Input
          ref={searchInput}
          value={query}
          aria-label={t("搜索本书批注")}
          placeholder={t("搜索本书批注")}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={keys}
        />
      </div>
      <ToggleGroup
        aria-label={t("引用方式")}
        size="sm"
        spacing={0}
        className="note-cite-mode"
        value={[chipOnly ? "chip" : "quote"]}
        onValueChange={(value: string[]) => {
          if (value[0]) setChipOnly(value[0] === "chip");
        }}
      >
        <ToggleGroupItem value="quote">{t("引用原文")}</ToggleGroupItem>
        <ToggleGroupItem value="chip">{t("仅标签")}</ToggleGroupItem>
      </ToggleGroup>
      {items.length ? (
        <div
          ref={list}
          role="listbox"
          tabIndex={-1}
          aria-label={t("本书批注")}
          className="note-cite-list"
        >
          {items.map((item, i) => (
            <button
              key={item.id}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === current}
              className="note-cite-item"
              onMouseEnter={() => setIndex(i)}
              onClick={() => cite(item.id)}
            >
              <span className="note-cite-quote">
                {item.quote ? `“${item.quote}”` : item.note}
              </span>
              <span className="note-cite-meta">
                <span
                  className="note-cite-bar"
                  style={{ background: item.color }}
                  aria-hidden="true"
                />
                {item.place} · {item.kind}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="note-cite-empty">
          {source.items.length ? t("没有匹配的批注") : t("本书还没有批注")}
        </p>
      )}
    </div>,
    container,
  );
}

/** What a hovered citation chip points to, with a way to open it. */
export function NoteCiteCard({
  editor,
  anchor,
  label,
  info,
  onOpen,
  onHover,
}: {
  editor: NoteEditorInstance;
  anchor: NoteRect;
  label: string;
  info: NoteCitationInfo | undefined;
  onOpen: () => void;
  onHover: (inside: boolean) => void;
}) {
  const { ref, position, container } = useFloating(editor, anchor, "above");
  return createPortal(
    <div
      ref={ref}
      className="note-cite-card"
      data-note-editor-popup=""
      data-annotation-preview=""
      style={{ ...position, visibility: position ? "visible" : "hidden" }}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      {info?.missing ? (
        <p className="note-cite-card-missing">{t("原文批注已删除")}</p>
      ) : info?.quote ? (
        <p
          className="note-cite-card-quote"
          style={
            info.color ? { borderLeftColor: info.color } : undefined
          }
        >
          {info.quote}
        </p>
      ) : null}
      <div className="note-cite-card-footer">
        <span className="note-cite-card-label">{label}</span>
        <Button
          size="xs"
          variant="ghost"
          className="rounded-full"
          onMouseDown={keepFocus}
          onClick={onOpen}
        >
          <ArrowUpRight />
          {t("跳转")}
        </Button>
      </div>
    </div>,
    container,
  );
}
