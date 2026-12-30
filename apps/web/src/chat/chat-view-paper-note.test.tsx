// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Message } from "@neoread/core";
import { paper } from "../papers/fixtures";
import { ChatSession } from "./chat-session";
import { ChatView } from "./ChatView";
import { useReaderStore } from "../store";

const { insertIntoPaperNote, toastSuccess, toastError, openChatDocument } =
  vi.hoisted(() => ({
    insertIntoPaperNote: vi.fn<
      (documentId: string, markdown: string) => Promise<"caret" | "end">
    >(async () => "end"),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    openChatDocument: vi.fn(async () => {}),
  }));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccess,
    error: toastError,
    info: vi.fn(),
  },
}));
vi.mock("../paper-note-insert", () => ({
  insertIntoPaperNote,
}));
vi.mock("./MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("../ProviderIdentity", () => ({ ProviderGlyph: () => null }));
vi.mock("../store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../store")>();
  return {
    ...actual,
    openChatDocument,
  };
});

const DOC_A = "a".repeat(32);
const DOC_B = "b".repeat(32);
const DELETED_DOC = "d".repeat(32);

const makeDoc = (id: string, title: string) => paper({ id, title });

const makeMessage = (
  id: string,
  role: Message["role"],
  content: string,
  extra: Partial<Message> = {},
): Message => ({
  id,
  documentId: DOC_A,
  role,
  content,
  createdAt: "2026-01-01T00:00:00Z",
  ...extra,
});

let root: Root, host: HTMLDivElement, session: ChatSession;
const originalGetAnimations = Element.prototype.getAnimations;
const originalDocuments = useReaderStore.getState().documents;

beforeEach(() => {
  Element.prototype.getAnimations = () => [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  useReaderStore.setState({
    documents: [makeDoc(DOC_A, "Paper A"), makeDoc(DOC_B, "Paper B")],
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  session?.dispose();
  host.remove();
  useReaderStore.setState({ documents: originalDocuments });
  vi.unstubAllGlobals();
  Element.prototype.getAnimations = originalGetAnimations;
  insertIntoPaperNote.mockReset().mockResolvedValue("end");
  toastSuccess.mockReset();
  toastError.mockReset();
  openChatDocument.mockReset().mockResolvedValue(undefined);
});

const noopArtifacts = {
  data: undefined,
  error: undefined,
  refresh: vi.fn(),
  update: vi.fn(),
};
const noopRuns = {
  data: undefined,
  error: undefined,
  refresh: vi.fn(),
  update: vi.fn(),
};

it("appends formatted answer with clickable citations to the current reader note and opens it via toast action", async () => {
  session = new ChatSession(
    {
      messages: async () => [
        makeMessage("u1", "user", "总结核心结论"),
        makeMessage("a1", "assistant", "核心结论见 [S1]。", {
          references: [
            {
              sourceId: "S1",
              text: "evidence",
              location: { type: "pdf", page: 4 },
              kind: "section",
            },
          ],
        }),
      ],
      stream: vi.fn(),
    },
    "s1",
  );
  await session.load();
  const onOpenPaperNote = vi.fn();

  await act(async () =>
    root.render(
      <ChatView
        session={session}
        chat={session.getSnapshot()}
        busy={false}
        reader={{
          documentId: DOC_A,
          toc: [],
          onNavigate: async () => {},
        }}
        onOpenPaperNote={onOpenPaperNote}
        onRegenerate={() => {}}
        artifacts={noopArtifacts}
        sessionRuns={noopRuns}
        onOpenArtifact={() => {}}
        onOpenRun={() => {}}
      />,
    ),
  );

  const buttons = host.querySelectorAll<HTMLButtonElement>(
    ".chat-paper-note-button",
  );
  expect(buttons).toHaveLength(1);
  expect(buttons[0]!.getAttribute("aria-label")).toBe("写入笔记");

  await act(async () => buttons[0]!.click());
  expect(insertIntoPaperNote).toHaveBeenCalledWith(
    DOC_A,
    `核心结论见 [第 4 页](neoread://open?id=${DOC_A}&page=4)。`,
  );
  expect(toastSuccess).toHaveBeenCalledWith(
    "已写入笔记末尾",
    expect.objectContaining({
      id: "neoread-answer-note",
      action: expect.objectContaining({ label: "查看笔记" }),
    }),
  );
  const action = toastSuccess.mock.calls[0]?.[1]?.action as
    | { onClick: () => void }
    | undefined;
  action?.onClick();
  expect(onOpenPaperNote).toHaveBeenCalledTimes(1);
});

it("scopes paper-note buttons accurately in workbench and guards against duplicate clicks or deleted documents", async () => {
  session = new ChatSession(
    {
      messages: async () => [
        makeMessage("u1", "user", "通用提问", { documentId: "" }),
        makeMessage("a-general", "assistant", "通用回答", { documentId: "" }),
        makeMessage("u2", "user", "问论文 B", { documentId: DOC_B }),
        makeMessage("a-doc-b", "assistant", "论文 B 的总结", {
          documentId: DOC_B,
        }),
        makeMessage("u3", "user", "已删论文", { documentId: DELETED_DOC }),
        makeMessage("a-deleted", "assistant", "旧回答", {
          documentId: DELETED_DOC,
        }),
      ],
      stream: vi.fn(),
    },
    "s2",
  );
  await session.load();

  let resolveInsert!: (value: "caret" | "end") => void;
  insertIntoPaperNote.mockImplementationOnce(
    () =>
      new Promise<"caret" | "end">((resolve) => {
        resolveInsert = resolve;
      }),
  );

  await act(async () =>
    root.render(
      <ChatView
        session={session}
        chat={session.getSnapshot()}
        busy={false}
        onRegenerate={() => {}}
        artifacts={noopArtifacts}
        sessionRuns={noopRuns}
        onOpenArtifact={() => {}}
        onOpenRun={() => {}}
      />,
    ),
  );

  expect(
    host.querySelector('[data-message-id="a-general"] .chat-paper-note-button'),
  ).toBeNull();
  expect(
    host.querySelector('[data-message-id="a-deleted"] .chat-paper-note-button'),
  ).toBeNull();

  const docBButton = host.querySelector<HTMLButtonElement>(
    '[data-message-id="a-doc-b"] .chat-paper-note-button',
  )!;
  expect(docBButton).not.toBeNull();
  expect(docBButton.getAttribute("aria-label")).toBe("写入《Paper B》笔记");

  // Rapid double-click triggers only a single write while in-flight.
  await act(async () => {
    docBButton.click();
    docBButton.click();
  });
  expect(insertIntoPaperNote).toHaveBeenCalledTimes(1);
  expect(insertIntoPaperNote).toHaveBeenCalledWith(DOC_B, "论文 B 的总结");

  await act(async () => {
    resolveInsert("end");
  });
  expect(toastSuccess).toHaveBeenCalledWith(
    "已写入《Paper B》笔记",
    expect.objectContaining({
      action: expect.objectContaining({ label: "打开文档" }),
    }),
  );
  const openAction = toastSuccess.mock.calls[0]?.[1]?.action as
    | { onClick: () => void }
    | undefined;
  await act(async () => {
    openAction?.onClick();
  });
  expect(openChatDocument).toHaveBeenCalledWith(DOC_B, "s2");
});

it("reports errors cleanly when inserting into the paper note fails", async () => {
  session = new ChatSession(
    {
      messages: async () => [
        makeMessage("u1", "user", "问题"),
        makeMessage("a1", "assistant", "回答内容"),
      ],
      stream: vi.fn(),
    },
    "s3",
  );
  await session.load();
  insertIntoPaperNote.mockRejectedValueOnce(new Error("磁盘已满"));

  await act(async () =>
    root.render(
      <ChatView
        session={session}
        chat={session.getSnapshot()}
        busy={false}
        reader={{
          documentId: DOC_A,
          toc: [],
          onNavigate: async () => {},
        }}
        onRegenerate={() => {}}
        artifacts={noopArtifacts}
        sessionRuns={noopRuns}
        onOpenArtifact={() => {}}
        onOpenRun={() => {}}
      />,
    ),
  );

  const button = host.querySelector<HTMLButtonElement>(
    ".chat-paper-note-button",
  )!;
  await act(async () => button.click());
  expect(toastError).toHaveBeenCalledWith("写入笔记失败", {
    description: "磁盘已满",
  });
  expect(
    host.querySelector(".chat-message-actions")?.hasAttribute("data-note-saved"),
  ).toBe(false);
});
