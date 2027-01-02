// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "@neoread/api";
import { AssistantPanel } from "./AssistantPanel";
import { ChatSession } from "./chat-session";
import { useConversationCitations } from "./citations";
import {
  buildSideChatHistory,
  maxSideChatResourceNumber,
  SideChatDrawer,
} from "./SideChatDrawer";

const mocks = vi.hoisted(() => ({
  sideChat: vi.fn(),
  validateEphemeralSource: vi.fn(),
  openChatDocument: vi.fn(),
}));

vi.mock("@neoread/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@neoread/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      validateEphemeralSource: mocks.validateEphemeralSource,
    },
    sideChat: mocks.sideChat,
  };
});

vi.mock("../store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../store")>();
  return {
    ...actual,
    openChatDocument: mocks.openChatDocument,
  };
});

vi.mock("./MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => {
    const citations = useConversationCitations();
    return (
      <div data-testid="markdown">
        {content}
        {citations?.sourceIds.map((id) => (
          <button
            key={id}
            type="button"
            data-citation={id}
            data-preview={citations.previews?.[id]?.text ?? ""}
            data-label={citations.previews?.[id]?.label ?? ""}
            onClick={() => citations.navigate(id)}
          >
            [{id}]
          </button>
        ))}
      </div>
    );
  },
}));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!Element.prototype.getAnimations) {
    Element.prototype.getAnimations = () => [];
  }
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  window.getSelection()?.removeAllRanges();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

it("streams multi-turn replies with accumulated history and clears cleanly on close or session switch", async () => {
  mocks.sideChat.mockImplementation(
    async (
      _sessionId: string,
      input: { prompt: string; history?: { role: string; content: string }[] },
      _signal: AbortSignal,
      emit: (event: ChatStreamEvent) => void,
    ) => {
      if (input.prompt === "什么是 KV Cache？") {
        emit({ event: "reasoning", data: { text: "先解释缓存机制" } });
        emit({ event: "delta", data: { text: "KV Cache 缓存注意力键值" } });
        emit({ event: "done", data: { ok: true } });
        return;
      }
      emit({ event: "delta", data: { text: "显存随序列长度线性增长" } });
      emit({ event: "done", data: { ok: true } });
    },
  );

  const onClose = vi.fn();
  const render = async (open: boolean, sessionId = "session-1") => {
    await act(async () => {
      root.render(
        <SideChatDrawer
          open={open}
          onClose={onClose}
          sessionId={sessionId}
          documentId="doc-1"
          provider="api"
          webSearch={{ provider: "off", url: "", hasKey: false }}
          getReadingLocation={() => ({ type: "pdf", page: 5 })}
        />,
      );
    });
  };

  await render(true);
  expect(host.querySelector('[aria-label="临时支线"]')).not.toBeNull();

  // Turn 1
  const input = () =>
    host.querySelector<HTMLTextAreaElement>('textarea[aria-label="临时支线提问"]')!;
  const sendBtn = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!;

  await act(async () => {
    setTextareaValue(input(), "什么是 KV Cache？");
  });
  await act(async () => {
    sendBtn().click();
  });

  expect(mocks.sideChat).toHaveBeenCalledTimes(1);
  expect(mocks.sideChat.mock.calls[0]?.[0]).toBe("session-1");
  expect(mocks.sideChat.mock.calls[0]?.[1]).toMatchObject({
    provider: "api",
    prompt: "什么是 KV Cache？",
    focusedDocumentId: "doc-1",
    readingLocation: { type: "pdf", page: 5 },
    webSearch: false,
    history: [],
  });
  expect(host.textContent).toContain("KV Cache 缓存注意力键值");

  // Turn 2: verifies completed turn 1 is passed in history
  await act(async () => {
    setTextareaValue(input(), "它为什么占显存？");
  });
  await act(async () => {
    sendBtn().click();
  });

  expect(mocks.sideChat).toHaveBeenCalledTimes(2);
  expect(mocks.sideChat.mock.calls[1]?.[1].history).toEqual([
    { role: "user", content: "什么是 KV Cache？" },
    { role: "assistant", content: "KV Cache 缓存注意力键值" },
  ]);
  expect(host.textContent).toContain("显存随序列长度线性增长");

  // Switching parent session clears ephemeral history
  await render(true, "session-2");
  expect(host.textContent).not.toContain("KV Cache 缓存注意力键值");
  expect(host.textContent).not.toContain("显存随序列长度线性增长");

  // Closing hides drawer
  await render(false, "session-2");
  expect(host.querySelector('[aria-label="临时支线"]')).toBeNull();
});

it("aborts in-flight requests on stop and excludes incomplete turns from subsequent history", async () => {
  let capturedSignal: AbortSignal | undefined;
  mocks.sideChat
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        capturedSignal = signal;
        emit({ event: "delta", data: { text: "写到一半…" } });
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    )
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        _signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        emit({ event: "delta", data: { text: "新问题完整回答" } });
        emit({ event: "done", data: { ok: true } });
      },
    );

  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-1"
        provider="api"
      />,
    );
  });

  const input = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="临时支线提问"]',
  )!;
  await act(async () => {
    setTextareaValue(input, "第一个问题");
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });

  expect(capturedSignal?.aborted).toBe(false);
  const stopBtn = host.querySelector<HTMLButtonElement>(
    'button[aria-label="停止回答"]',
  )!;
  expect(stopBtn).not.toBeNull();

  await act(async () => {
    stopBtn.click();
  });
  expect(capturedSignal?.aborted).toBe(true);
  expect(host.textContent).toContain("已停止");

  // Next turn should NOT include the cancelled pair in history
  await act(async () => {
    setTextareaValue(input, "第二个问题");
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });

  expect(mocks.sideChat).toHaveBeenCalledTimes(2);
  expect(mocks.sideChat.mock.calls[1]?.[1].history).toEqual([]);
  expect(host.textContent).toContain("新问题完整回答");

  // Clear button removes ephemeral turns without closing the drawer
  const clearBtn = host.querySelector<HTMLButtonElement>(
    'button[aria-label="清空临时支线"]',
  )!;
  expect(clearBtn).not.toBeNull();
  await act(async () => {
    clearBtn.click();
  });
  expect(host.textContent).not.toContain("新问题完整回答");
  expect(host.querySelector('[aria-label="临时支线"]')).not.toBeNull();
});

it("seeds side-chat with initialQuote, sends default explanation prompt, and triggers from AssistantPanel selection bar", async () => {
  const session = new ChatSession({
    messages: async () => [
      { id: "u1", documentId: "doc-1", role: "user", content: "讲讲位置编码", createdAt: "" },
      { id: "a1", documentId: "doc-1", role: "assistant", content: "模型使用 RoPE 旋转位置编码处理长序列。", createdAt: "" },
    ],
    stream: async () => {},
  });
  await session.load();

  const onSideChatAnswer = vi.fn();
  await act(async () => {
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
        onSideChatAnswer={onSideChatAnswer}
      />,
    );
  });

  const answerText = host.querySelector(".chat-answer-body [data-testid='markdown']")!.firstChild!;
  const range = document.createRange();
  range.setStart(answerText, 5);
  range.setEnd(answerText, 9);
  const sel = window.getSelection()!;
  await act(async () => {
    answerText.parentElement!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });

  const toolbar = host.querySelector('[aria-label="选中回答操作"]');
  expect(toolbar).not.toBeNull();
  const askSideBtn = [...toolbar!.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("临时问一下"),
  );
  expect(askSideBtn).toBeDefined();
  await act(async () => {
    askSideBtn!.click();
  });
  expect(onSideChatAnswer).toHaveBeenCalledExactlyOnceWith("RoPE");

  // Render SideChatDrawer with that quoted text and submit without typing a custom question.
  mocks.sideChat.mockImplementation(
    async (
      _sessionId: string,
      _input: unknown,
      _signal: AbortSignal,
      emit: (event: ChatStreamEvent) => void,
    ) => {
      emit({ event: "delta", data: { text: "RoPE 通过复数旋转注入相对位置。" } });
      emit({ event: "done", data: { ok: true } });
    },
  );

  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-1"
        provider="api"
        initialQuote="RoPE"
      />,
    );
  });

  expect(host.querySelector("[data-side-chat-quote]")?.textContent).toContain("RoPE");
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });

  expect(mocks.sideChat).toHaveBeenCalledTimes(1);
  expect(mocks.sideChat.mock.calls[0]?.[1].prompt).toBe(
    "> RoPE\n\n请结合当前上下文，简明解释这段内容。",
  );
  expect(host.querySelector("[data-side-chat-quote]")).toBeNull();
});

it("forwards tool library resources across turns and trims multi-byte history within the UTF-8 byte budget", () => {
  const r1 = {
    id: "R1",
    kind: "document" as const,
    documentId: "doc-a",
    title: "Paper A",
  };
  const r2 = {
    id: "R2",
    kind: "document" as const,
    documentId: "doc-b",
    title: "Paper B",
  };
  // Each 3000-char Chinese answer is 9000 UTF-8 bytes; 3 pairs exceed a 20,000-byte budget.
  const longZh = "测".repeat(3000);
  const messages = [
    { role: "user" as const, content: "第一轮" },
    {
      role: "assistant" as const,
      content: longZh,
      status: "completed" as const,
      tools: [
        {
          id: "t1",
          kind: "tool" as const,
          tool: "library_read",
          title: "读取",
          startedAt: "2026-12-28T00:00:00Z",
          status: "completed" as const,
          resources: [r1],
        },
      ],
    },
    { role: "user" as const, content: "第二轮" },
    {
      role: "assistant" as const,
      content: longZh,
      status: "completed" as const,
      tools: [
        {
          id: "t2",
          kind: "tool" as const,
          tool: "library_read",
          title: "读取",
          startedAt: "2026-12-28T00:00:01Z",
          status: "completed" as const,
          resources: [r2],
        },
      ],
    },
    { role: "user" as const, content: "第三轮" },
    {
      role: "assistant" as const,
      content: longZh,
      status: "completed" as const,
    },
  ];

  const trimmed = buildSideChatHistory(messages, 20_000);
  // Keeps only the newest 2 pairs (4 messages) within 20,000 bytes, preserving R1 from dropped turn 1.
  expect(trimmed).toHaveLength(4);
  expect(trimmed[0]).toEqual({ role: "user", content: "第二轮" });
  expect(trimmed[1]).toEqual({
    role: "assistant",
    content: longZh,
    resources: [r1, r2],
  });
  expect(trimmed[2]).toEqual({ role: "user", content: "第三轮" });
  expect(trimmed[3]).toEqual({ role: "assistant", content: longZh });

  const totalBytes = trimmed.reduce(
    (sum, turn) =>
      sum +
      new TextEncoder().encode(turn.content).length +
      (turn.resources
        ? new TextEncoder().encode(JSON.stringify(turn.resources)).length
        : 0),
    0,
  );
  expect(totalBytes).toBeLessThanOrEqual(20_000);

  // Even a single oversized pair trims cleanly instead of exceeding the server's byte budget.
  const singleOversized = buildSideChatHistory(
    [
      { role: "user", content: "问".repeat(500) },
      {
        role: "assistant",
        content: "答".repeat(5000),
        status: "completed",
        tools: [
          {
            id: "t3",
            kind: "tool",
            tool: "library_read",
            title: "读取",
            startedAt: "2026-12-28T00:00:02Z",
            status: "completed",
            resources: [r1],
          },
        ],
      },
    ],
    2000,
  );
  expect(singleOversized).toHaveLength(2);
  expect(singleOversized[1]?.resources).toEqual([r1]);
  const singleBytes = singleOversized.reduce(
    (sum, turn) =>
      sum +
      new TextEncoder().encode(turn.content).length +
      (turn.resources
        ? new TextEncoder().encode(JSON.stringify(turn.resources)).length
        : 0),
    0,
  );
  expect(singleBytes).toBeLessThanOrEqual(2000);
});

it("wires ephemeral document sources to ChatCitationNavigation in reader and workbench modes", async () => {
  const source1 = {
    sourceId: "S1",
    blockId: "p3-b1",
    corpusRevision: "rev-1",
    contentHash: "hash-1",
    text: "Attention scales quadratically with sequence length.",
    location: { type: "pdf" as const, page: 3 },
    kind: "section" as const,
  };
  const source2 = {
    sourceId: "S2",
    blockId: "p4-b2",
    corpusRevision: "rev-1",
    contentHash: "hash-2",
    text: "FlashAttention tiles QKV in SRAM.",
    location: { type: "pdf" as const, page: 4 },
    kind: "section" as const,
  };
  mocks.validateEphemeralSource.mockResolvedValue({
    valid: true,
    location: source1.location,
  });
  let releaseTurn1: (() => void) | undefined;
  mocks.sideChat
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        _signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        emit({ event: "sources", data: { sources: [source1] } });
        emit({ event: "delta", data: { text: "根据原文 [S1] 可知复杂度为二次。" } });
        await new Promise<void>((resolve) => {
          releaseTurn1 = resolve;
        });
        emit({ event: "done", data: { ok: true } });
      },
    )
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        _signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        // First attempt emits S2 then falls back; retry finishes without emitting new sources
        // and still inherits S1 from completed turn 1 while discarding failed-attempt S2.
        emit({ event: "sources", data: { sources: [source2] } });
        emit({ event: "fallback", data: { message: "正在切换备用模型重试" } });
        emit({ event: "delta", data: { text: "仍然可以参考 [S1]。" } });
        emit({ event: "done", data: { ok: true } });
      },
    );

  const onNavigate = vi.fn().mockResolvedValue(undefined);
  const flashReference = vi.fn();
  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-1"
        documentId="doc-1"
        reader={{
          documentId: "doc-1",
          toc: [],
          adapter: { flashReference } as never,
          onNavigate,
        }}
        provider="api"
      />,
    );
  });

  const input = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="临时支线提问"]',
  )!;
  await act(async () => {
    setTextareaValue(input, "复杂度是多少？");
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });

  // Navigable during streaming before `done` arrives
  const streamingCite = host.querySelector<HTMLButtonElement>(
    'button[data-citation="S1"]',
  );
  expect(streamingCite).not.toBeNull();
  expect(streamingCite?.dataset.preview).toBe(source1.text);
  expect(streamingCite?.dataset.label).toContain("S1");
  await act(async () => {
    streamingCite!.click();
  });
  expect(onNavigate).toHaveBeenCalledWith(source1.location, source1.text);
  expect(flashReference).toHaveBeenCalledWith(source1.location, source1.text);

  await act(async () => {
    releaseTurn1?.();
  });

  // Turn 2: fallback drops failed attempt's S2 while preserving completed turn 1's S1
  await act(async () => {
    setTextareaValue(input, "再确认一下");
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });
  const markdowns = host.querySelectorAll('[data-testid="markdown"]');
  expect(markdowns).toHaveLength(2);
  expect(
    markdowns[1]!.querySelector('button[data-citation="S1"]'),
  ).not.toBeNull();
  expect(markdowns[1]!.querySelector('button[data-citation="S2"]')).toBeNull();

  // Workbench mode (originDocumentId without reader or focusedDocumentId) opens source via openChatDocument
  mocks.openChatDocument.mockResolvedValue(undefined);
  mocks.sideChat.mockImplementationOnce(
    async (
      _sessionId: string,
      _input: unknown,
      _signal: AbortSignal,
      emit: (event: ChatStreamEvent) => void,
    ) => {
      emit({ event: "sources", data: { sources: [source1] } });
      emit({ event: "delta", data: { text: "见 [S1]。" } });
      emit({ event: "done", data: { ok: true } });
    },
  );
  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-wb"
        originDocumentId="doc-origin"
        provider="api"
      />,
    );
  });
  const wbInput = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="临时支线提问"]',
  )!;
  await act(async () => {
    setTextareaValue(wbInput, "看下原文");
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });
  expect(mocks.sideChat.mock.calls.at(-1)?.[1].focusedDocumentId).toBeUndefined();
  const wbCite = host.querySelector<HTMLButtonElement>(
    'button[data-citation="S1"]',
  )!;
  expect(wbCite).not.toBeNull();
  await act(async () => {
    wbCite.click();
  });
  expect(mocks.validateEphemeralSource).toHaveBeenCalledWith(
    "doc-origin",
    source1,
    expect.any(AbortSignal),
  );
  expect(mocks.openChatDocument).toHaveBeenCalledWith(
    "doc-origin",
    "session-wb",
    source1.location,
    source1.text,
  );

  // Stale corpus revision / validation failure blocks navigation and surfaces error
  mocks.openChatDocument.mockClear();
  mocks.validateEphemeralSource.mockRejectedValueOnce(
    new Error("原文版本已更新，历史引用位置需要重新确认"),
  );
  await act(async () => {
    wbCite.click();
  });
  expect(mocks.openChatDocument).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "原文版本已更新",
  );
});

it("pins parent fork baseMessageId and inherits parent R-citations without colliding with concurrent main turns", async () => {
  const parentR1 = {
    id: "R1",
    kind: "document" as const,
    documentId: "doc-parent",
    title: "Parent Paper",
  };
  const concurrentMainR2 = {
    id: "R2",
    kind: "document" as const,
    documentId: "doc-main-concurrent",
    title: "Concurrent Main Paper",
  };
  const initialParentMessages = [
    { id: "m-u1", documentId: "", role: "user" as const, content: "先看第一篇", createdAt: "" },
    {
      id: "m-a1",
      documentId: "",
      role: "assistant" as const,
      content: "结论见 [R1]",
      createdAt: "",
      tools: [
        {
          id: "t-parent",
          kind: "tool" as const,
          tool: "library_read",
          title: "读取",
          startedAt: "",
          status: "completed" as const,
          resources: [parentR1],
        },
      ],
    },
  ];
  mocks.sideChat
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        _signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        emit({ event: "delta", data: { text: "主线已经提到 [R1]。" } });
        emit({ event: "done", data: { ok: true } });
      },
    )
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        _signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        emit({ event: "delta", data: { text: "继续参考 [R1]。" } });
        emit({ event: "done", data: { ok: true } });
      },
    );

  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-fork"
        parentMessages={initialParentMessages}
        provider="api"
      />,
    );
  });

  const input = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="临时支线提问"]',
  )!;
  await act(async () => {
    setTextareaValue(input, "解释 [R1]");
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });

  // Inherited parent [R1] is immediately available as a citation in SideChatDrawer
  expect(mocks.sideChat.mock.calls[0]?.[1].baseMessageId).toBe("m-a1");
  const r1Cite = host.querySelector<HTMLButtonElement>('button[data-citation="R1"]');
  expect(r1Cite).not.toBeNull();
  expect(r1Cite?.dataset.preview).toBe("Parent Paper");

  // Concurrent main turn completes and adds m-a2 with its own R2; side-chat stays pinned to m-a1
  const updatedParentMessages = [
    ...initialParentMessages,
    { id: "m-u2", documentId: "", role: "user" as const, content: "主线并发", createdAt: "" },
    {
      id: "m-a2",
      documentId: "",
      role: "assistant" as const,
      content: "主线读了 [R2]",
      createdAt: "",
      tools: [
        {
          id: "t-main-r2",
          kind: "tool" as const,
          tool: "library_read",
          title: "读取",
          startedAt: "",
          status: "completed" as const,
          resources: [concurrentMainR2],
        },
      ],
    },
  ];
  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-fork"
        parentMessages={updatedParentMessages}
        provider="api"
      />,
    );
  });

  await act(async () => {
    setTextareaValue(input, "再问一句");
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!
      .click();
  });
  expect(mocks.sideChat.mock.calls[1]?.[1].baseMessageId).toBe("m-a1");
  // Concurrent main turn's R2 was not injected into the pinned side-chat scope
  expect(host.querySelector('button[data-citation="R2"]')).toBeNull();
});

it("waits for parentLoaded before pinning baseMessageId and sends maxResourceNumber beyond 200-item history caps", async () => {
  const manyResources = Array.from({ length: 205 }, (_, i) => ({
    id: `R${i + 1}`,
    kind: "document" as const,
    documentId: `doc-${i + 1}`,
    title: `Paper ${i + 1}`,
  }));
  expect(
    maxSideChatResourceNumber([], [
      {
        tools: [
          {
            id: "t-many",
            kind: "tool",
            tool: "library_read",
            title: "读取",
            startedAt: "",
            status: "completed",
            resources: manyResources,
          },
        ],
      },
    ]),
  ).toBe(205);

  mocks.sideChat
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        _signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        emit({
          event: "tool",
          data: {
            id: "t-many",
            kind: "tool",
            tool: "library_read",
            title: "读取",
            startedAt: "",
            status: "completed",
            resources: manyResources,
          },
        });
        emit({ event: "delta", data: { text: "已读取 [R205]。" } });
        emit({ event: "done", data: { ok: true } });
      },
    )
    .mockImplementationOnce(
      async (
        _sessionId: string,
        _input: unknown,
        _signal: AbortSignal,
        emit: (event: ChatStreamEvent) => void,
      ) => {
        emit({ event: "delta", data: { text: "下一轮不重号。" } });
        emit({ event: "done", data: { ok: true } });
      },
    );

  // While parentLoaded is false, sending is blocked so empty [] never pins baseMessageId="".
  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-load-gate"
        parentMessages={[]}
        parentLoaded={false}
        provider="api"
      />,
    );
  });

  const input = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="临时支线提问"]',
  )!;
  const sendBtn = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="发送问题"]')!;
  await act(async () => {
    setTextareaValue(input, "等加载完再问");
  });
  expect(sendBtn().disabled).toBe(true);
  await act(async () => {
    sendBtn().click();
  });
  expect(mocks.sideChat).not.toHaveBeenCalled();

  // Once parent history finishes loading, send unlocks and pins the loaded baseMessageId.
  const loadedParent = [
    { id: "m-u1", documentId: "", role: "user" as const, content: "历史问题", createdAt: "" },
    { id: "m-a1", documentId: "", role: "assistant" as const, content: "历史回答", createdAt: "" },
  ];
  await act(async () => {
    root.render(
      <SideChatDrawer
        open
        onClose={() => {}}
        sessionId="session-load-gate"
        parentMessages={loadedParent}
        parentLoaded={true}
        provider="api"
      />,
    );
  });
  expect(sendBtn().disabled).toBe(false);
  await act(async () => {
    sendBtn().click();
  });
  expect(mocks.sideChat).toHaveBeenCalledTimes(1);
  expect(mocks.sideChat.mock.calls[0]?.[1].baseMessageId).toBe("m-a1");

  // Turn 2: history[1].resources is capped at 200, while maxResourceNumber=205 preserves the upper bound.
  await act(async () => {
    setTextareaValue(input, "再读一篇新论文");
  });
  await act(async () => {
    sendBtn().click();
  });
  expect(mocks.sideChat).toHaveBeenCalledTimes(2);
  const turn2Input = mocks.sideChat.mock.calls[1]?.[1];
  expect(turn2Input.history[1].resources).toHaveLength(200);
  expect(turn2Input.maxResourceNumber).toBe(205);
});
