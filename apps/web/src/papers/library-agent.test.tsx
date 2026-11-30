// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import type { LibraryChatSession, Message, PDFLocation } from "@neoread/core";
import { useReaderStore } from "../store";
import { paper } from "./fixtures";
import { LibraryAgentPanel } from "./LibraryAgentPanel";
import { LibraryAnswer } from "./LibrarySources";
import {
  forgetLibraryChatDraft,
  listLibraryChatDrafts,
} from "../chat/library-chat-drafts";

vi.mock("@neoread/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@neoread/api")>();
  return {
    ...original,
    api: {
      ...original.api,
      libraryChatSessions: vi.fn(),
      chatSessions: vi.fn(async () => []),
      sessionMessages: vi.fn(async () => []),
      createLibraryChatSession: vi.fn(),
      updateChatSession: vi.fn(),
      deleteChatSession: vi.fn(),
      validateLibraryEvidence: vi.fn(),
      processing: vi.fn(async () => [{ documentId: "b", phase: "done" }]),
    },
  };
});
vi.mock("../ModelSelector", () => ({ ModelSelector: () => null }));
vi.mock("../chat/AssistantPanel", () => ({ AssistantPanel: () => null }));
vi.mock("../chat/SessionPicker", () => ({
  SessionPicker: ({
    current,
    sessions,
    onCreate,
    onChange,
    onRename,
    onDelete,
  }: {
    current?: LibraryChatSession;
    sessions: LibraryChatSession[];
    onCreate: () => void;
    onChange: (id: string) => void;
    onRename: (id: string, title: string) => Promise<void>;
    onDelete: (id: string) => Promise<void>;
  }) => (
    <>
      <select
        aria-label="选择会话"
        value={current?.id ?? ""}
        onChange={(event) => onChange(event.target.value)}
      >
        {sessions.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}
          </option>
        ))}
      </select>
      <button onClick={onCreate}>新建会话</button>
      <button onClick={() => current && void onRename(current.id, "方法对比")}>
        改名
      </button>
      <button onClick={() => current && void onDelete(current.id)}>删除</button>
    </>
  ),
}));

const documents = [
  paper({ id: "a", title: "论文 A" }),
  paper({ id: "b", title: "论文 B" }),
];
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  for (const { id } of listLibraryChatDrafts()) forgetLibraryChatDraft(id);
  useReaderStore.setState({
    documents,
    active: null,
    linkTarget: null,
    libraryPreferences: { mode: "papers" },
    aiConfig: { primary: "codex" } as never,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (categoryKey: string, documentIds: string[]) =>
  act(async () => {
    root.render(
      <LibraryAgentPanel
        scope={{ category: "研究方法", categoryKey, documentIds }}
        onClose={() => {}}
        onSettings={() => {}}
      />,
    );
  });
const selected = () => host.querySelector<HTMLSelectElement>("select")!.value;
const click = (text: string) =>
  act(async () => {
    Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === text)!
      .click();
  });

it("keeps paper snapshots and selections scoped to the category", async () => {
  const saved: LibraryChatSession = {
    id: "library-existing",
    documentId: "library",
    title: "研究路线",
    provider: "codex",
    createdAt: "now",
    updatedAt: "now",
    scope: {
      category: "研究方法",
      categoryKey: "folder:研究方法",
      documentIds: ["a"],
    },
  };
  vi.mocked(api.libraryChatSessions).mockResolvedValue([saved]);
  await render("folder:研究方法", ["a", "b"]);
  expect(selected()).toBe(saved.id);
  expect(host.textContent).toContain("1 篇");
  await click("新建会话");
  const newDraft = selected();
  expect(newDraft).not.toBe(saved.id);
  expect(host.textContent).toContain("2 篇");

  // A tag and folder can have identical display names.
  await render("tag:研究方法", ["b"]);
  expect(selected()).not.toBe(newDraft);
  expect(host.textContent).toContain("1 篇");
  await render("folder:研究方法", ["a", "b"]);
  expect(selected()).toBe(newDraft);
  expect(api.createLibraryChatSession).not.toHaveBeenCalled();
});

it("persists a manually named draft and removes the saved conversation", async () => {
  const load = vi.mocked(api.libraryChatSessions).mockResolvedValue([]);
  const create = vi
    .mocked(api.createLibraryChatSession)
    .mockImplementation(async (provider, scope, options) => {
      const item = {
        id: options!.id!,
        title: options!.title!,
        titleManual: options!.titleManual,
        documentId: "library",
        provider,
        createdAt: "now",
        updatedAt: "now",
        scope,
      };
      load.mockResolvedValue([item]);
      return item;
    });
  await render("all", ["a", "b"]);
  const id = selected();
  await click("改名");
  expect(create).toHaveBeenCalledExactlyOnceWith(
    "codex",
    expect.objectContaining({ documentIds: ["a", "b"] }),
    { id, title: "方法对比", titleManual: true },
  );
  expect(selected()).toBe(id);
  expect(host.querySelector("option")?.textContent).toBe("方法对比");
  await click("删除");
  expect(api.deleteChatSession).toHaveBeenCalledWith("library", id);
  expect(selected()).not.toBe(id);
});

it.each([{ sourceId: "S1" }, { blockId: "paper-b-paragraph-7" }])(
  "opens a verified cross-paper citation at its native paragraph (%j)",
  async (reference) => {
    const citation = reference.sourceId ?? reference.blockId!;
    const location: PDFLocation = {
      type: "pdf",
      page: 7,
      quote: "已验证的段落",
      rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.05 }],
    };
    const message: Message = {
      id: "answer",
      documentId: "library",
      role: "assistant",
      content: `讨论 [${citation}]`,
      createdAt: "now",
      references: [
        {
          ...reference,
          documentId: "b",
          documentTitle: "论文 B",
          text: "已验证的段落",
          location,
        },
      ],
    };
    vi.mocked(api.validateLibraryEvidence).mockResolvedValue({
      valid: true,
      documentId: "b",
      location,
    });
    await act(async () =>
      root.render(
        <LibraryAnswer message={message} sessionId="library-existing">
          {message.content}
        </LibraryAnswer>,
      ),
    );
    await click(`[${citation}] 论文 B第 7 页`);
    expect(api.validateLibraryEvidence).toHaveBeenCalledWith(
      "library-existing",
      "answer",
      citation,
      expect.any(AbortSignal),
    );
    expect(useReaderStore.getState().active?.id).toBe("b");
    expect(useReaderStore.getState().linkTarget).toEqual({
      id: "b",
      reference: { location, text: "已验证的段落" },
    });
  },
);
