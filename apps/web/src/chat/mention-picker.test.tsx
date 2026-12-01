// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatMention } from "@neoread/core";
import { paper } from "../papers/fixtures";
import { ChatCommandInput } from "./ChatCommandInput";
import { parseMentionTrigger, useMentionPicker } from "./MentionPicker";

vi.mock("@neoread/api", () => ({ api: { skills: vi.fn(async () => []) } }));
vi.mock("./custom-prompts", () => ({
  useCustomPrompts: () => ({ prompts: [] }),
}));

const documents = [
  paper({
    id: "pdf",
    title: "Graph Neural Networks",
    author: "Ada Lovelace",
    metadata: { date: "2024-01", translatedTitle: "图神经网络" },
    folders: ["Research/Graphs"],
    tags: [" Graph ", "GNN"],
  }),
  paper({ id: "epub", type: "epub", title: "Attention", tags: ["graph", " "] }),
  paper({
    id: "trash",
    deletedAt: "yesterday",
    title: "Deleted",
    folders: ["Deleted"],
    tags: ["Deleted"],
  }),
  paper({
    id: "book",
    library: "books",
    title: "Book only",
    folders: ["Book"],
    tags: ["Book"],
  }),
];
const preferences = {
  categories: ["Empty", "Research"],
  smartCategories: [{ id: "models", name: "Models", tags: ["transformers"] }],
};
const send = vi.fn(),
  newChat = vi.fn();
function Composer() {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [value, onChange] = useState("");
  const [mentions, onMentionsChange] = useState<ChatMention[]>([]);
  const props = useMentionPicker({
    inputRef,
    value,
    onChange,
    mentions,
    onMentionsChange,
    documents,
    preferences,
  });
  return (
    <ChatCommandInput
      {...props}
      inputRef={inputRef}
      value={value}
      onChange={onChange}
      onSkillChange={() => {}}
      onExit={() => {}}
      onNew={newChat}
      onSend={() => send(value, mentions)}
    />
  );
}

let root: Root, host: HTMLDivElement, input: HTMLTextAreaElement;
const setValue = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  "value",
)!.set!;
async function type(value: string, caret = value.length) {
  await act(async () => {
    setValue.call(input, value);
    input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function key(key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        cancelable: true,
        bubbles: true,
        ...init,
      }),
    );
  });
}
const options = () =>
  [
    ...document.querySelectorAll(
      '[role="listbox"] [role="option"][aria-label]',
    ),
  ].map((item) => item.getAttribute("aria-label"));
const selected = () =>
  document
    .getElementById(input.getAttribute("aria-activedescendant")!)
    ?.getAttribute("aria-label");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Composer />));
  input = host.querySelector("textarea")!;
  await act(async () => input.focus());
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("recognizes a token at the caret only at the start or after whitespace", () => {
  expect(parseMentionTrigger("@")).toEqual({
    prefix: "@",
    query: "",
    start: 0,
    end: 1,
  });
  expect(parseMentionTrigger("问\n#GN")).toEqual({
    prefix: "#",
    query: "GN",
    start: 2,
    end: 5,
  });
  expect(parseMentionTrigger("问 @Graph 结论", 5)).toEqual({
    prefix: "@",
    query: "Gr",
    start: 2,
    end: 8,
  });
  for (const value of [
    "mail@domain",
    "c#",
    "@x ",
    "/prompt @",
    "##tag",
    "https://a/#z",
  ])
    expect(parseMentionTrigger(value)).toBeUndefined();
});

it("groups live PDF and EPUB papers, folders, smart categories and normalized tags", async () => {
  await type("@");
  expect(options()).toEqual([
    "论文 Graph Neural Networks",
    "论文 Attention",
    "分类 Empty",
    "分类 Research",
    "分类 Research/Graphs",
    "智能分类 Models",
    "标签 GNN",
    "标签 Graph",
  ]);
  for (const query of ["gnns", "图经网", "lvc", "2024"]) {
    await type("@" + query);
    expect(options()).toContain("论文 Graph Neural Networks");
  }
  await type("@regr");
  expect(options()).toEqual(["分类 Research/Graphs"]);
  for (const query of ["mds", "trfm"]) {
    await type("@" + query);
    expect(options()).toEqual(["智能分类 Models"]);
  }
  await type("#Gr");
  expect(options()).toEqual(["标签 Graph"]);
});

it("navigates and selects with Enter or Tab, deduplicates, and removes chips individually", async () => {
  await type("@");
  expect(selected()).toBe("论文 Graph Neural Networks");
  await key("ArrowUp");
  expect(selected()).toBe("标签 Graph");
  await key("ArrowDown");
  await key("ArrowDown");
  expect(selected()).toBe("论文 Attention");
  await key("Tab");
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  await type("@att");
  await key("Enter");
  expect(
    host.querySelectorAll('[aria-label="移除提及 Attention"]'),
  ).toHaveLength(1);
  await type("阅读 #Graph 后比较", 7);
  await key("Enter");
  expect(input.value).toBe("阅读  后比较");
  expect(input.selectionStart).toBe(3);
  expect(send).not.toHaveBeenCalled();
  await key("Enter");
  expect(send).toHaveBeenLastCalledWith("阅读  后比较", [
    { kind: "document", id: "epub", label: "Attention" },
    { kind: "tag", value: "Graph", label: "Graph" },
  ]);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="移除提及 Attention"]')!
      .click(),
  );
  expect(host.querySelector('[aria-label="移除提及 Attention"]')).toBeNull();
  expect(host.querySelector('[aria-label="移除提及 Graph"]')).not.toBeNull();
});

it("honors composition and Escape and leaves slash commands in control", async () => {
  await type("@图");
  await key("Enter", { isComposing: true });
  await key("Escape", { keyCode: 229 });
  expect(input.value).toBe("@图");
  expect(selected()).toBe("论文 Graph Neural Networks");
  await key("Escape");
  expect(options()).toEqual([]);
  await key("Enter");
  expect(send).toHaveBeenCalledWith("@图", []);
  await type("/prompt");
  await key("Enter");
  await type("/prompt @图");
  expect(
    document.querySelector('[role="listbox"]')?.getAttribute("aria-label"),
  ).toBe("常用 prompt");
  expect(document.querySelector('[aria-label="提及候选"]')).toBeNull();
  await type("/ne");
  await key("Enter");
  expect(newChat).toHaveBeenCalledOnce();
});

it("opens an editable skill draft for a library composer without a document", async () => {
  await type("/create-skill 比较两篇论文");
  await key("Enter");
  const fields = document.querySelectorAll<HTMLInputElement>(
    '[role="dialog"] input',
  );
  expect(fields[1]?.value).toBe("比较两篇论文");
  expect(send).not.toHaveBeenCalled();
});
