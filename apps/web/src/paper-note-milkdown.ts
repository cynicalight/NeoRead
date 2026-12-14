import {
  Editor,
  defaultValueCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  parserCtx,
  remarkCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import {
  commonmark,
  imageSchema,
  htmlSchema,
  linkSchema,
} from "@milkdown/kit/preset/commonmark";
import { gfm, extendListItemSchemaForTask } from "@milkdown/kit/preset/gfm";
import { history } from "@milkdown/kit/plugin/history";
import { EditorState, Selection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $view } from "@milkdown/kit/utils";
import { Slice } from "@milkdown/kit/prose/model";
import { visit } from "unist-util-visit";
import {
  paperNoteMath,
  normalizeMathLists,
  type MathEditRequest,
} from "./paper-note-math";
import { isNoteImagePath } from "@neoread/api";
import {
  acquireNoteImage,
  pastedNoteImages,
  type NoteImageRequest,
  type NoteInsertionPoint,
} from "./note-images";
import type { Root, RootContent } from "mdast";
import { t } from "./i18n";

const isLineBreak = (value: string) => /^<br\s*\/?\s*>$/i.test(value.trim());
// Keep the original HTML spelling in Markdown, but show a real inline break.
const lineBreakHTML = htmlSchema.extendSchema((previous) => (ctx) => ({
  ...previous(ctx),
  toDOM: (node) =>
    isLineBreak(node.attrs.value) ? ["br"] : previous(ctx).toDOM!(node),
}));

// Keep destinations as Markdown data; editing must never navigate or fetch.
const inertLink = linkSchema.extendSchema((previous) => (ctx) => ({
  ...previous(ctx),
  parseDOM: [
    {
      tag: "span[data-note-link]",
      getAttrs: (dom) => ({
        href: (dom as HTMLElement).dataset.noteLink,
        title: (dom as HTMLElement).getAttribute("title"),
      }),
    },
    ...(previous(ctx).parseDOM ?? []),
  ],
  toDOM: (mark) => [
    "span",
    { "data-note-link": mark.attrs.href, title: mark.attrs.title },
    0,
  ],
}));
const inertImage = imageSchema.extendSchema((previous) => (ctx) => ({
  ...previous(ctx),
  parseDOM: [
    {
      tag: "span[data-note-image]",
      getAttrs: (dom) => {
        const element = dom as HTMLElement;
        return {
          src: element.dataset.noteImage ?? "",
          alt: element.dataset.alt ?? "",
          title: element.getAttribute("title") ?? "",
        };
      },
    },
    ...(previous(ctx).parseDOM ?? []),
  ],
  toDOM: (node) => [
    "span",
    {
      "data-note-image": node.attrs.src,
      "data-alt": node.attrs.alt,
      title: node.attrs.title,
      class: "text-muted-foreground",
    },
    t("[图片：{{alt}}]", { alt: node.attrs.alt || t("未加载") }),
  ],
}));
// Only library-managed images load, through the authenticated cache. The
// Markdown keeps `assets/…`; object URLs exist only in this view's DOM.
const noteImageView = (onOpen?: (request: NoteImageRequest) => void) =>
  $view(inertImage.node, () => (initial) => {
    let node = initial;
    let release: (() => void) | undefined;
    const dom = document.createElement("span");
    dom.className = "note-image-node";
    const render = () => {
      release?.();
      release = undefined;
      const { src, alt, title } = node.attrs as Record<string, string>;
      dom.dataset.noteImage = src;
      dom.dataset.alt = alt;
      if (title) dom.title = title;
      else dom.removeAttribute("title");
      dom.textContent = t("[图片：{{alt}}]", { alt: alt || t("未加载") });
      if (!isNoteImagePath(src)) return;
      const image = acquireNoteImage(src);
      const current = image.release;
      release = current;
      image.url.then(
        (url) => {
          if (release !== current) return;
          const img = document.createElement("img");
          img.src = url;
          img.alt = alt;
          img.draggable = false;
          if (!title && onOpen) dom.title = t("双击查看大图");
          dom.replaceChildren(img);
        },
        () => {
          if (release === current)
            dom.textContent = t("[图片加载失败：{{alt}}]", {
              alt: alt || t("未加载"),
            });
        },
      );
    };
    render();
    dom.ondblclick = (event) => {
      const { src, alt } = node.attrs as Record<string, string>;
      if (!onOpen || !isNoteImagePath(src)) return;
      event.preventDefault();
      onOpen({ path: src, alt });
    };
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        const changed = (["src", "alt", "title"] as const).some(
          (key) => next.attrs[key] !== node.attrs[key],
        );
        node = next;
        if (changed) render();
        return true;
      },
      ignoreMutation: () => true,
      destroy() {
        release?.();
        release = undefined;
      },
    };
  });
const taskCheckbox = extendListItemSchemaForTask.extendSchema(
  (previous) => (ctx) => ({
    ...previous(ctx),
    toDOM: (node) => {
      if (node.attrs.checked == null) return previous(ctx).toDOM!(node);
      return [
        "li",
        {
          "data-item-type": "task",
          "data-label": node.attrs.label,
          "data-list-type": node.attrs.listType,
          "data-spread": node.attrs.spread,
          "data-checked": node.attrs.checked,
        },
        [
          "input",
          {
            type: "checkbox",
            checked: node.attrs.checked ? "" : undefined,
            contenteditable: "false",
            "aria-label": t("完成任务"),
            "data-note-task": "",
          },
        ],
        ["div", 0],
      ];
    },
  }),
);

const supported = new Set([
  "root",
  "paragraph",
  "heading",
  "text",
  "emphasis",
  "strong",
  "delete",
  "link",
  "image",
  "inlineCode",
  "code",
  "blockquote",
  "list",
  "listItem",
  "break",
  "thematicBreak",
  "table",
  "tableRow",
  "tableCell",
  "math",
  "inlineMath",
]);
function assertSupported(tree: Root | RootContent) {
  // Milkdown emits <br /> for empty paragraphs and parses bare br as breaks.
  // Allow these before its HTML transformer, without admitting arbitrary HTML.
  if (tree.type === "html" && isLineBreak(tree.value)) return;
  if (!supported.has(tree.type) || ("meta" in tree && tree.meta))
    throw new Error(t("笔记包含暂不支持的格式，已保留在源码中编辑"));
  if ("children" in tree) tree.children.forEach(assertSupported);
}

/** All rich dependencies stay behind PaperNoteRichEditor's dynamic import. */
export async function createPaperNoteEditor(
  host: HTMLElement,
  markdown: string | (() => string),
  onChange: (markdown: string) => void,
  {
    ariaLabel = t("编辑论文笔记"),
    onEditMath,
    onOpenImage,
    onPasteImages,
  }: {
    ariaLabel?: string;
    onEditMath?: (request: MathEditRequest) => void;
    onOpenImage?: (request: NoteImageRequest) => void;
    /** Receives pasted image files and where their Markdown belongs. */
    onPasteImages?: (files: File[], point: NoteInsertionPoint) => void;
  } = {},
) {
  let ready = false;
  let currentMarkdown = "";
  // Pending paste positions follow every later edit until their upload lands.
  const points = new Set<{ pos: number }>();
  const editor = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, host);
      // Inspect the original AST before Milkdown's HTML/reference transformers.
      ctx.set(defaultValueCtx, "");
      ctx.set(editorViewOptionsCtx, {
        attributes: {
          role: "textbox",
          "aria-label": ariaLabel,
          "aria-multiline": "true",
          spellcheck: "false",
        },
        handlePaste(view, event) {
          if (
            view.state.selection.$from.parent.type.spec.code ||
            view.state.selection.$from
              .marks()
              .some((mark) => mark.type.spec.code)
          )
            return false;
          const files = onPasteImages
            ? pastedNoteImages(event.clipboardData)
            : [];
          if (files.length) {
            const { from, to } = view.state.selection;
            const selected =
              from === to ? null : view.state.doc.slice(from, to);
            const point = { pos: from };
            points.add(point);
            onPasteImages!(files, {
              insert(markdown) {
                if (!points.delete(point) || view.isDestroyed) return false;
                const { doc } = view.state;
                let pos = Math.min(point.pos, doc.content.size);
                const $pos = doc.resolve(pos);
                if ($pos.parent.type.spec.code) pos = $pos.after();
                const slice = Slice.maxOpen(
                  ctx.get(parserCtx)(markdown).content,
                );
                const end = Math.min(pos + (to - from), doc.content.size);
                const replaceTo =
                  selected && doc.slice(pos, end).eq(selected) ? end : pos;
                view.dispatch(
                  view.state.tr.replaceRange(pos, replaceTo, slice),
                );
                return true;
              },
              release: () => points.delete(point),
            });
            return true;
          }
          const text = event.clipboardData?.getData("text/plain");
          if (!text || event.clipboardData?.getData("text/html")) return false;
          const tree = ctx.get(remarkCtx).parse(text);
          let hasMath = false;
          visit(tree, ["math", "inlineMath"], () => {
            hasMath = true;
          });
          if (!hasMath) return false;
          try {
            assertSupported(tree);
          } catch {
            return false;
          }
          const doc = ctx.get(parserCtx)(text);
          view.dispatch(
            view.state.tr
              .replaceSelection(Slice.maxOpen(doc.content))
              .scrollIntoView(),
          );
          return true;
        },
        handleDOMEvents: {
          click(view, event) {
            if (
              !(event.target instanceof HTMLInputElement) ||
              !event.target.hasAttribute("data-note-task")
            )
              return false;
            const pos = view.state.doc.resolve(view.posAtDOM(event.target, 0));
            for (let depth = pos.depth; depth > 0; depth--) {
              const node = pos.node(depth);
              if (node.type.name !== "list_item") continue;
              event.preventDefault();
              view.dispatch(
                view.state.tr.setNodeAttribute(
                  pos.before(depth),
                  "checked",
                  !node.attrs.checked,
                ),
              );
              return true;
            }
            return false;
          },
        },
        dispatchTransaction(this: EditorView, transaction) {
          const previous = this.state.doc;
          if (transaction.docChanged) {
            normalizeMathLists(transaction);
            for (const point of points)
              point.pos = transaction.mapping.map(point.pos, -1);
          }
          const next = this.state.apply(transaction);
          this.updateState(next);
          // Selection, mount, and mode switches must never rewrite raw Markdown.
          // Do this synchronously: the shared autosave is the only debounce.
          if (ready && !previous.eq(next.doc)) {
            currentMarkdown = ctx.get(serializerCtx)(next.doc);
            onChange(currentMarkdown);
          }
        },
      });
    })
    .use(commonmark)
    .use(gfm)
    .use(history)
    .use(
      [
        ...paperNoteMath(onEditMath),
        noteImageView(onOpenImage),
        inertLink,
        inertImage,
        taskCheckbox,
        lineBreakHTML,
      ].flat(),
    );
  await editor.create();
  try {
    const setMarkdown = (value: string) => {
      if (ready && value === currentMarkdown) return;
      assertSupported(editor.ctx.get(remarkCtx).parse(value));
      const view = editor.ctx.get(editorViewCtx);
      const doc = editor.ctx.get(parserCtx)(value);
      if (!view.state.doc.eq(doc)) {
        // An external replacement is a new undo baseline. Never let undo restore
        // an obsolete draft over another editor's changes. Local typing skips this.
        const selection = Selection.near(
          doc.resolve(Math.min(view.state.selection.head, doc.content.size)),
        );
        const wasReady = ready;
        ready = false;
        try {
          view.updateState(
            EditorState.create({
              doc,
              selection,
              schema: view.state.schema,
              plugins: view.state.plugins,
            }),
          );
        } finally {
          ready = wasReady;
        }
      }
      currentMarkdown = value;
    };
    setMarkdown(typeof markdown === "function" ? markdown() : markdown);
    ready = true;
    return Object.assign(editor, {
      setMarkdown,
      focus: () => editor.ctx.get(editorViewCtx).focus(),
    });
  } catch (error) {
    await editor.destroy();
    throw error;
  }
}
