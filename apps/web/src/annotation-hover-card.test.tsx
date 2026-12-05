// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { addNoteAnchorSource } from "./readers/note-anchors";
import { reportDiagnostic } from "./diagnostics";
vi.mock("./diagnostics", () => ({ reportDiagnostic: vi.fn() }));
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { Annotation, ReaderAnnotationTarget } from "@neoread/core";
import { api } from "@neoread/api";
import {
  AnnotationHoverCard,
  type AnnotationNoteEditor,
} from "./AnnotationHoverCard";
const target: ReaderAnnotationTarget = {
  ids: ["a", "b"],
  anchor: { x: 100, top: 80, bottom: 100 },
};
const annotations = [
  { id: "a", note: "具体批注内容", location: { type: "pdf", page: 1 } },
  { id: "b", note: "第二条批注", location: { type: "pdf", page: 1 } },
] as Annotation[];
const edit = vi.fn();
const move = vi.fn();
let root: Root, host: HTMLDivElement;
const render = async (
  value: ReaderAnnotationTarget | null,
  notes = annotations,
  editor: AnnotationNoteEditor | null = null,
  options: Partial<ComponentProps<typeof AnnotationHoverCard>> = {},
) => {
  await act(async () =>
    root.render(
      <AnnotationHoverCard
        target={value}
        annotations={notes}
        editor={editor}
        onEdit={edit}
        onLayout={move}
        {...options}
      />,
    ),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60);
  });
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.mocked(reportDiagnostic).mockClear();
  edit.mockClear();
  move.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("shows all notes without stealing focus and edits the double-clicked note", async () => {
  const input = document.createElement("input");
  document.body.append(input);
  onTestFinished(() => input.remove());
  input.focus();
  await render(target);
  expect(document.body.textContent).toContain("具体批注内容");
  expect(document.body.textContent).toContain("第二条批注");
  expect(document.activeElement).toBe(input);
  // The action row is gone: deleting lives on the annotation toolbar.
  expect(
    document.querySelectorAll("[data-annotation-preview] button"),
  ).toHaveLength(0);
  const second = [
    ...document.querySelectorAll("[data-annotation-preview] [data-note-id]"),
  ].find((item) => item.textContent?.includes("第二条批注"))!;
  await act(async () =>
    second.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })),
  );
  expect(edit).toHaveBeenCalledOnce();
  expect(edit.mock.calls[0][0]).toBe(annotations[1]);
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});
it("allows crossing into the card and closes after leaving", async () => {
  await render(target);
  await render(null);
  const card = document.querySelector("[data-annotation-preview]")!;
  await act(async () =>
    card.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(document.body.textContent).toContain("具体批注内容");
  await act(async () =>
    card.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});
it("does not show an empty note and removes deleted notes", async () => {
  await render(
    target,
    annotations.map((a) => ({ ...a, note: " " })),
  );
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
  await render(target);
  expect(document.body.textContent).toContain("具体批注内容");
  await render(target, []);
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});

it("closes when reading scrolls so it cannot remain attached to an old position", async () => {
  await render(target);
  await act(async () => window.dispatchEvent(new Event("scroll")));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});

const editor = (value: string, initial = ""): AnnotationNoteEditor => ({
  anchor: target.anchor,
  documentId: "doc",
  kind: "note",
  editing: !!initial,
  initial,
  value,
  saving: false,
  canAnswer: false,
  onChange: vi.fn(),
  onSave: vi.fn(),
  onSaveAndAnswer: vi.fn(),
  onClose: vi.fn(),
});

it("edits in the same card and keeps a typed draft on Escape only", async () => {
  const draft = editor("新批注");
  const onSave = vi.mocked(draft.onSave);
  const onClose = vi.mocked(draft.onClose);
  await render(null, annotations, draft);
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent === "源码")!
      .click(),
  );
  const input = document.querySelector<HTMLTextAreaElement>(
    "[data-annotation-preview] textarea",
  )!;
  expect(input.value).toBe("新批注");
  console.log("ACTIVE", document.activeElement?.outerHTML.slice(0, 200));
  expect(document.activeElement).toBe(input);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="保存"]')!.click(),
  );
  expect(onSave).toHaveBeenCalledOnce();
  await act(async () =>
    document.body.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true }),
    ),
  );
  expect(onClose).not.toHaveBeenCalled();
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

it("cannot save an empty new note", async () => {
  await render(null, annotations, editor(" "));
  expect(
    document.querySelector<HTMLButtonElement>('[aria-label="保存"]')!.disabled,
  ).toBe(true);
});

const dragCard = async (card: HTMLElement, from: Element = card) => {
  card.setPointerCapture = () => {};
  await act(async () =>
    from.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  await act(async () =>
    card.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 50, clientY: 30 }),
    ),
  );
  await act(async () => card.dispatchEvent(new MouseEvent("pointerup")));
};

it("drags without a mode switch, then stays open until dismissed", async () => {
  await render(target);
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  await dragCard(card);
  expect(edit).not.toHaveBeenCalled();
  await render(null);
  await act(async () =>
    card.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(document.body.textContent).toContain("具体批注内容");
  await act(async () =>
    card.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});

it("remembers a dropped card in zoom-independent card units", async () => {
  // The page is zoomed to 200%, so screen offsets halve when stored.
  const remove = addNoteAnchorSource((id) =>
    id === "a" ? { rect: new DOMRect(200, 300, 9, 9), scale: 2 } : undefined,
  );
  try {
    await render(target, [annotations[0]]);
    const card = document.querySelector<HTMLElement>(
      "[data-annotation-preview]",
    )!;
    expect(card.style.zoom).toBe("2");
    card.getBoundingClientRect = () => new DOMRect(260, 280, 288, 100);
    await dragCard(card);
    expect(move).toHaveBeenCalledExactlyOnceWith("a", { x: 25.5, y: -10 });
  } finally {
    remove();
  }
});

it("pins always-shown PDF cards to the live note end inside the reader", async () => {
  const page = document.createElement("div");
  const layer = document.createElement("div");
  document.body.append(page, layer);
  onTestFinished(() => {
    page.remove();
    layer.remove();
  });
  const end = {
    contextElement: page,
    getBoundingClientRect: () => new DOMRect(200, 300, 9, 9),
  };
  const remove = addNoteAnchorSource((id) =>
    id === "a"
      ? {
          rect: end.getBoundingClientRect(),
          scale: 2,
          element: end,
          container: layer,
        }
      : undefined,
  );
  try {
    await render(null, [annotations[0]], null, {
      alwaysShow: true,
      layouts: { a: { x: 30, y: 5 } },
    });
    const card = document.querySelector<HTMLElement>(
      "[data-annotation-preview]",
    )!;
    // Rendered in the reader's clipping layer, not over the toolbar.
    expect(layer.contains(card)).toBe(true);
    // Starts where the layout puts it (marker end + 30 × 2, top + 5 × 2),
    // then follows the 40 × 20 px drag: 20 × 10 card units at 200%.
    let calls = 0;
    card.getBoundingClientRect = () =>
      calls++
        ? new DOMRect(309, 330, 288, 100)
        : new DOMRect(269, 310, 288, 100);
    await dragCard(card);
    expect(card.className).toContain("data-open:animate-none");
    expect(move).toHaveBeenCalledExactlyOnceWith("a", { x: 50, y: 15 });
  } finally {
    remove();
  }
});

it("resizes from an edge and keeps the box in card units", async () => {
  const remove = addNoteAnchorSource((id) =>
    id === "a" ? { rect: new DOMRect(200, 300, 9, 9), scale: 2 } : undefined,
  );
  try {
    await render(target, [annotations[0]], null, {
      layouts: { a: { x: 51, y: -20, w: 144, h: 50 } },
    });
    const card = document.querySelector<HTMLElement>(
      "[data-annotation-preview]",
    )!;
    expect(card.style.width).toBe("144px");
    expect(card.style.height).toBe("50px");
    // A resized card fits its text to the box.
    expect(
      card.querySelector<HTMLElement>("[data-note-id]")!.parentElement!.style
        .fontSize,
    ).not.toBe("");
    card.getBoundingClientRect = () => new DOMRect(260, 280, 288, 100);
    await dragCard(card, card.querySelector('[data-resize="se"]')!);
    // 40 × 20 screen px at 200% is 20 × 10 card units.
    expect(move).toHaveBeenCalledExactlyOnceWith("a", {
      x: 25.5,
      y: -10,
      w: 164,
      h: 60,
    });
  } finally {
    remove();
  }
});

it("always shows visible notes without hovering, ignoring outside presses", async () => {
  const remove = addNoteAnchorSource((id) =>
    id === "b" ? { rect: new DOMRect(200, 300, 9, 9), scale: 1 } : undefined,
  );
  try {
    await render(null, annotations, null, { alwaysShow: true, opacity: 0.6 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const cards = document.querySelectorAll<HTMLElement>(
      "[data-annotation-preview]",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("第二条批注");
    expect(cards[0].style.opacity).toBe("0.6");
    await act(async () =>
      document.body.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      ),
    );
    expect(document.querySelectorAll("[data-annotation-preview]")).toHaveLength(
      1,
    );
    // Double clicking an always-shown card edits its note.
    const note = cards[0].querySelector("[data-note-id]")!;
    await act(async () =>
      note.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
    );
    expect(edit).not.toHaveBeenCalled();
    await act(async () =>
      note.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })),
    );
    expect(edit.mock.calls[0][0]).toBe(annotations[1]);
  } finally {
    remove();
  }
});

it("renders saved Markdown in the hover preview", async () => {
  await render(target, [{ ...annotations[0], note: "# 要点\n\n**重点**" }]);
  expect(
    document.querySelector("[data-annotation-preview] h1")?.textContent,
  ).toBe("要点");
  expect(
    document.querySelector("[data-annotation-preview] strong")?.textContent,
  ).toBe("重点");
});

it("focuses the rich editor and saves Markdown with the keyboard shortcut", async () => {
  const draft = editor("# 标题\n\n**内容**", "# 标题\n\n**内容**");
  await render(null, annotations, draft);
  await act(async () => {
    await vi.waitFor(() =>
      expect(
        document.querySelector(".ProseMirror[aria-label='编辑批注']"),
      ).not.toBeNull(),
    );
  });
  const rich = document.querySelector<HTMLElement>(".ProseMirror")!;
  expect(document.activeElement).toBe(rich);
  expect(rich.querySelector("h1")?.textContent).toBe("标题");
  expect(draft.onChange).not.toHaveBeenCalled();
  await act(async () =>
    rich.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(draft.onSave).toHaveBeenCalledOnce();
  await act(async () =>
    rich.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
      }),
    ),
  );
  expect(draft.onSave).toHaveBeenCalledOnce();
});

it("preserves unsupported annotation content in editable source and reports its own fallback", async () => {
  const draft = editor("<section>保留原内容</section>");
  await render(null, annotations, draft);
  await act(async () => {
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("暂不支持的格式"),
    );
  });
  const source = document.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(reportDiagnostic).toHaveBeenCalledWith({
    level: "warn",
    event: "annotation_note.editor.initialize_fallback",
    detail: "unsupported_format",
  });
  expect(source.value).toBe(draft.value);
  expect(source.disabled).toBe(false);
  expect(draft.onChange).not.toHaveBeenCalled();
});

it("blocks further editing and shortcut submission while saving", async () => {
  const draft = { ...editor("**保存中**"), saving: true };
  await render(null, annotations, draft);
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(input.disabled).toBe(true);
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    ),
  );
  expect(draft.onSave).not.toHaveBeenCalled();
});

it("keeps source-mode HTML visible as inert text in saved previews", async () => {
  const note = '<section>保留原内容</section>\n<script>alert("x")</script>';
  await render(target, [{ ...annotations[0], note }]);
  const preview = document.querySelector(
    "[data-annotation-preview] .message-markdown",
  )!;
  expect(preview.textContent).toContain(note);
  expect(preview.querySelector("section,script")).toBeNull();
});

it("renders editor-generated line breaks while retaining Markdown links and literal code", async () => {
  await render(target, [
    {
      ...annotations[0],
      note: "第一行<br />第二行\n\n`<section>` [链接](https://example.com)",
    },
  ]);
  const preview = document.querySelector(
    "[data-annotation-preview] .message-markdown",
  )!;
  expect(preview.querySelector("br")).not.toBeNull();
  expect(preview.querySelector("code")?.textContent).toBe("<section>");
  expect(preview.querySelector("a")?.getAttribute("href")).toBe(
    "https://example.com",
  );
});

const asset = (char: string) => `assets/${char.repeat(64)}.png`;

it("keeps saving disabled until a pasted image is in the draft", async () => {
  let finish!: (value: { path: string }) => void;
  const pending = new Promise<{ path: string }>(
    (resolve) => (finish = resolve),
  );
  const upload = vi.spyOn(api, "uploadNoteImage").mockReturnValue(pending);
  vi.setSystemTime(new Date(2026, 10, 18, 9, 5, 7));
  const draft = editor("前后");
  await render(null, annotations, draft);
  const sourceTab = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ].find((tab) => tab.textContent === "源码")!;
  await act(async () => sourceTab.click());
  const input = document.querySelector<HTMLTextAreaElement>(
    "[data-annotation-preview] textarea",
  )!;
  input.setSelectionRange(1, 1);
  const file = new File(["png"], "image.png", { type: "image/png" });
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: [file], getData: () => "" },
  });
  await act(async () => input.dispatchEvent(event));
  expect(upload).toHaveBeenCalledExactlyOnceWith("doc", file);
  const save = () =>
    document.querySelector<HTMLButtonElement>('[aria-label="保存"]')!;
  expect(save().disabled).toBe(true);
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
      }),
    ),
  );
  expect(draft.onSave).not.toHaveBeenCalled();
  await act(async () => finish({ path: asset("1") }));
  expect(draft.onChange).toHaveBeenLastCalledWith(
    `前![2026-11-18_09-05-07](${asset("1")})后`,
  );
  expect(save().disabled).toBe(false);
  upload.mockRestore();
});

it("shows saved note images from the library only", async () => {
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:preview"),
    revokeObjectURL: vi.fn(),
  });
  const load = vi
    .spyOn(api, "noteImage")
    .mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  await render(target, [
    {
      ...annotations[0],
      note: `![截图](${asset("2")}) ![远程](https://example.com/x.png)`,
    },
  ]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const preview = document.querySelector(
    "[data-annotation-preview] .message-markdown",
  )!;
  expect(load).toHaveBeenCalledExactlyOnceWith(
    asset("2"),
    expect.any(AbortSignal),
  );
  expect(
    [...preview.querySelectorAll("img")].map((img) => img.getAttribute("src")),
  ).toEqual(["blob:preview"]);
  expect(preview.textContent).toContain("[图片：远程]");
  load.mockRestore();
});
