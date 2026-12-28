// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { ChatRun, ChatRunInstruction, Message } from "@neoread/core";
import { RequestError, type ChatApproval } from "@neoread/api";
import { AssistantPanel } from "./AssistantPanel";
import { useReaderStore } from "../store";
import {
  ChatSession,
  type ChatInput,
  type ChatTransport,
} from "./chat-session";

vi.mock("./MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
// Provider icons are unrelated to retry behavior; avoid loading their full
// asset registry in these lifecycle tests.
vi.mock("../ProviderIdentity", () => ({ ProviderGlyph: () => null }));
let root: Root, host: HTMLDivElement, session: ChatSession;
const originalGetAnimations = Element.prototype.getAnimations;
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
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  session.dispose();
  host.remove();
  vi.unstubAllGlobals();
  Element.prototype.getAnimations = originalGetAnimations;
});
const question: ChatInput = {
  focusedDocumentId: "doc",
  provider: "codex",
  prompt: "question",
  context: "",
  references: [],
  attachments: [],
};
const button = (text: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (element) =>
      element.textContent === text ||
      element.getAttribute("aria-label") === text,
  );

it("keeps concurrent reader approvals independent through replay and delayed POST results", async () => {
  let emit!: Parameters<ChatTransport["stream"]>[3];
  let finish!: () => void, fail!: (error: Error) => void;
  const resolveApproval = vi.fn<NonNullable<ChatTransport["resolveApproval"]>>()
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new RequestError("审批已失效", undefined, undefined, 409));
  const run: ChatRun = {
    id: "turn", sessionId: "reader", documentId: "doc", provider: "codex",
    userMessageId: "question", status: "running", startedAt: "",
  };
  const request: ChatApproval = {
    id: "file", threadId: run.sessionId, turnId: run.id, attemptId: "a", itemId: "i",
    name: "read", args: { path: "../[report](file:///secret)", offset: 2 }, canRemember: true,
    reason: "将访问工作区以外的文件或目录",
    deadline: new Date(Date.now() + 30_000).toISOString(),
  };
  const command = {
    ...request, id: "command", itemId: "shell", name: "bash", canRemember: false,
    script: "echo '<em>unsafe</em>'\u202e.sh",
    args: { command: "echo '<b>test</b>'\\nls", timeout: 10 },
  };
  session = new ChatSession({
    messages: async () => [{
      id: "question", sessionId: "reader", documentId: "doc", role: "user",
      content: "检查报告", createdAt: "", chatRun: run,
    }],
    latestRun: async () => run,
    stream: vi.fn(),
    resolveApproval,
    resume: async (_, _signal, receive) => {
      emit = receive;
      emit({ event: "approval", data: request });
      emit({ event: "approval", data: command });
      emit({ event: "approval", data: request });
      await new Promise<void>((resolve) => { finish = resolve; });
    },
  }, "reader");
  await session.load();
  await act(async () => root.render(
    <AssistantPanel session={session} empty={null} extras={() => null}
      references={() => null} onRegenerate={() => {}} />,
  ));
  expect(host.querySelectorAll('[aria-label="调用参数"]')).toHaveLength(2);
  expect(host.querySelector("time")?.dateTime).toBe(request.deadline);
  expect(host.textContent).toContain(request.reason);
  expect(host.textContent).toContain(request.args.path);
  expect(host.textContent).toContain(command.args.command);
  expect(host.querySelector("details pre")?.textContent).toBe("echo '<em>unsafe</em>'\\u202e.sh");
  expect(host.querySelector("dl a, dl b, details em")).toBeNull();
  expect(host.textContent.match(/本会话记住此操作/g)).toHaveLength(1);
  await act(async () => {
    button("本会话记住此操作")!.click();
    button("允许一次")!.click();
  });
  expect(resolveApproval).toHaveBeenCalledExactlyOnceWith(run, "file", "session", expect.any(AbortSignal));
  expect(button("拒绝")!.disabled).toBe(true);
  await act(async () => {
    emit({ event: "approval_end", data: { id: "file", decision: "deny" } });
    emit({ event: "approval", data: request });
    fail(new Error("late"));
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).not.toContain(request.args.path);
  expect(button("拒绝")!.disabled).toBe(false);
  await act(async () => button("拒绝")!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("请重试");
  await act(async () => button("拒绝")!.click());
  expect(resolveApproval).toHaveBeenLastCalledWith(run, "command", "deny", expect.any(AbortSignal));
  expect(button("允许一次")).toBeUndefined();
  await act(async () => {
    emit({ event: "done", data: { ok: true } });
    finish();
  });
});

it("renders PDF activity as a running trace without duplicating it beside partial output", async () => {
  let emit!: Parameters<ChatTransport["stream"]>[3];
  let finish!: () => void;
  session = new ChatSession({
    messages: async () => [],
    stream: async (_id, _input, _signal, onEvent) => {
      emit = onEvent;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
  });
  await session.load();
  await act(async () =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    ),
  );
  let completion!: Promise<void>;
  await act(async () => {
    completion = session.send(question);
  });
  await act(async () => {
    emit({ event: "delta", data: { text: "已经收到的回答" } });
    emit({
      event: "activity",
      data: {
        phase: "reading",
        tool: "read_passage",
        message: "正在查询 PDF 第 3 页",
      },
    });
  });
  expect(
    host.querySelector('[data-slot="trace-line"][data-status="running"]')
      ?.textContent,
  ).toContain("正在查询 PDF 第 3 页");
  expect(host.textContent.match(/正在查询 PDF 第 3 页/g)).toHaveLength(1);
  expect(host.textContent).toContain("已经收到的回答");
  await act(async () => {
    emit({ event: "error", data: { error: "读取失败" } });
    finish();
    await completion;
  });
  expect(host.querySelector('[data-status="running"]')).toBeNull();
  expect(host.textContent).toContain("读取失败");
});

it.each([
  ["content_policy", true],
  ["upstream", false],
] as const)("emphasizes only a content-policy refusal (%s)", async (kind, emphasized) => {
  const error = "由于安全问题模型拒绝回答";
  session = new ChatSession({
    messages: async () => [],
    stream: async (_id, _input, _signal, emit) => {
      emit({ event: "error", data: { error, kind } });
    },
  });
  await session.load();
  await session.send(question);
  await act(async () =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    ),
  );
  const status = host.querySelector(".chat-action-status");
  expect(status?.textContent).toContain(error);
  const warning = status?.querySelector(".text-destructive");
  expect(!!warning).toBe(emphasized);
  expect(!!warning?.querySelector('svg[aria-hidden="true"]')).toBe(emphasized);
  expect(button("重新生成")).toBeDefined();
});

it("shows regeneration for failures, disables it during model saving, and replaces the old row", async () => {
  let history: Message[] = [];
  const providers: string[] = [];
  const stream: ChatTransport["stream"] = async (_, input, _signal, emit) => {
    providers.push(input.provider);
    history = [
      {
        id: input.userMessageId!,
        documentId: "doc",
        role: "user",
        content: "question",
        createdAt: "2026-10-15",
      },
    ];
    if (providers.length === 1) {
      emit({ event: "delta", data: { text: "old partial" } });
      emit({ event: "error", data: { error: "failed" } });
    } else {
      history.push({
        id: "answer",
        documentId: "doc",
        role: "assistant",
        content: "replacement answer",
        createdAt: "2026-10-15",
      });
      emit({ event: "done", data: { ok: true } });
    }
  };
  session = new ChatSession({ messages: async () => history, stream });
  await session.load();
  await session.send(question);
  let selected = "codex";
  let completion: Promise<void> | undefined;
  const render = (saving: boolean) =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        regenerateDisabled={saving}
        onRegenerate={() => {
          completion = session.regenerate(selected);
        }}
      />,
    );
  await act(async () => render(true));
  expect(button("重试同步")).toBeUndefined();
  expect(button("重新生成")?.disabled).toBe(true);
  act(() => button("重新生成")!.click());
  expect(providers).toEqual(["codex"]);
  selected = "api";
  await act(async () => render(false));
  await act(async () => {
    button("重新生成")!.click();
    await completion;
  });
  expect(providers).toEqual(["codex", "api"]);
  expect(host.textContent).not.toContain("old partial");
  expect(host.textContent).toContain("replacement answer");
  expect(host.querySelectorAll(".chat-question")).toHaveLength(1);
  expect(button("重新生成")).toBeUndefined();
});

it("offers regeneration only for the latest unanswered turn", async () => {
  const regenerate = vi.fn();
  session = new ChatSession({
    messages: async () => [],
    stream: async (_id, input, _signal, emit) => {
      emit({ event: "delta", data: { text: `Partial: ${input.prompt}` } });
      emit({ event: "error", data: { error: "interrupted" } });
    },
  });
  await session.load();
  await session.send({ ...question, prompt: "first" });
  await session.send({ ...question, prompt: "second" });
  await act(async () =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={regenerate}
      />,
    ),
  );
  const retry = button("重新生成");
  expect(host.textContent).toContain("Partial: first");
  expect(retry?.closest(".chat-message")?.textContent).toContain("Partial: second");
  expect(host.querySelectorAll('[aria-label="重新生成"]')).toHaveLength(1);
});

it("history load failure offers reload and never calls regeneration", async () => {
  const messages = vi
    .fn<ChatTransport["messages"]>()
    .mockRejectedValueOnce(new Error("history offline"))
    .mockResolvedValue([]);
  const stream = vi.fn<ChatTransport["stream"]>();
  const regenerate = vi.fn();
  session = new ChatSession({ messages, stream });
  await session.load();
  await act(async () =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={regenerate}
      />,
    ),
  );
  expect(button("重新生成")).toBeUndefined();
  expect(button("重试同步")).toBeUndefined();
  expect(button("重新加载")).toBeDefined();
  await act(async () => button("重新加载")!.click());
  expect(session.getSnapshot().loaded).toBe(true);
  expect(stream).not.toHaveBeenCalled();
  expect(regenerate).not.toHaveBeenCalled();
});

it.each(["error", "eof"] as const)(
  "keeps the same regeneration button after %s and repeated save-check failures",
  async (mode) => {
    const messages = vi.fn<ChatTransport["messages"]>().mockResolvedValue([]);
    const stream = vi.fn<ChatTransport["stream"]>(
      async (_id, _input, _signal, emit) => {
        emit({ event: "delta", data: { text: "retained partial" } });
        if (mode === "error")
          emit({ event: "error", data: { error: "failed" } });
      },
    );
    session = new ChatSession({ messages, stream });
    await session.load();
    messages.mockRejectedValue(new Error("offline"));
    await session.send(question);
    let retry: Promise<void> | undefined;
    await act(async () =>
      root.render(
        <AssistantPanel
          session={session}
          empty={null}
          extras={() => null}
          references={() => null}
          onRegenerate={() => {
            retry = session.regenerate("api");
          }}
        />,
      ),
    );
    const regenerateButton = button("重新生成");
    expect(regenerateButton).toBeDefined();
    expect(button("重试同步")).toBeUndefined();
    expect(button("重新加载")).toBeUndefined();
    for (let attempt = 0; attempt < 2; attempt++) {
      await act(async () => {
        regenerateButton!.click();
        await retry;
      });
      expect(button("重新生成")).toBe(regenerateButton);
      expect(regenerateButton?.disabled).toBe(false);
      expect(host.textContent).toContain("暂时无法读取对话记录，请稍后重试。");
      expect(host.textContent).toContain("retained partial");
      expect(button("重试同步")).toBeUndefined();
      expect(button("重新加载")).toBeUndefined();
      expect(stream).toHaveBeenCalledTimes(1);
    }
  },
);

it("offers to restore a saved answer without generating again", async () => {
  let history: Message[] = [];
  const messages = vi.fn<ChatTransport["messages"]>(async () => history);
  const stream = vi.fn<ChatTransport["stream"]>(
    async (_id, input, _signal, emit) => {
      history = [
        {
          id: input.userMessageId!,
          documentId: "doc",
          role: "user",
          content: "question",
          createdAt: "2026-10-15",
        },
        {
          id: "saved",
          documentId: "doc",
          role: "assistant",
          content: "saved answer",
          createdAt: "2026-10-15",
        },
      ];
      emit({ event: "done", data: { ok: true } });
    },
  );
  session = new ChatSession({ messages, stream });
  await session.load();
  messages.mockRejectedValueOnce(new Error("offline"));
  await session.send(question);
  const regenerate = vi.fn();
  await act(async () =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={regenerate}
      />,
    ),
  );
  expect(button("重新生成")).toBeUndefined();
  expect(button("重试同步")).toBeUndefined();
  expect(button("恢复回答")).toBeDefined();
  await act(async () => button("恢复回答")!.click());
  expect(host.textContent).toContain("saved answer");
  expect(button("恢复回答")).toBeUndefined();
  expect(stream).toHaveBeenCalledTimes(1);
  expect(regenerate).not.toHaveBeenCalled();
});

it("offers a real continue action for a saved checkpoint without regenerating the question", async () => {
  let history: Message[] = [];
  let run: import("@neoread/core").ChatRun | undefined;
  const regenerate = vi.fn();
  const stream = vi.fn<ChatTransport["stream"]>(
    async (_id, input, _signal, emit) => {
      history = [
        {
          id: input.userMessageId!,
          documentId: "doc",
          role: "user",
          content: input.prompt,
          createdAt: "now",
        },
      ];
      run = {
        id: "checkpoint-run",
        documentId: "doc",
        sessionId: "session",
        userMessageId: input.userMessageId!,
        provider: "api",
        status: "failed",
        resumable: true,
        startedAt: "now",
      };
      emit({ event: "delta", data: { text: "unfinished" } });
      emit({ event: "error", data: { error: "upstream 502" } });
    },
  );
  const continueRun = vi.fn<NonNullable<ChatTransport["continueRun"]>>(
    async (active, _signal, emit) => {
      expect(active.id).toBe("checkpoint-run");
      history.push({
        id: "answer",
        documentId: "doc",
        role: "assistant",
        content: "continued successfully",
        createdAt: "now",
      });
      run = { ...active, status: "completed", resumable: false };
      emit({ event: "done", data: { ok: true } });
    },
  );
  session = new ChatSession({
    messages: async () => history,
    latestRun: async () => run,
    stream,
    continueRun,
  });
  await session.load();
  await session.send(question);
  await act(async () =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={regenerate}
      />,
    ),
  );
  expect(button("继续")).toBeDefined();
  expect(button("重新生成")).toBeUndefined();
  expect(host.textContent).toContain("upstream 502。回答已暂停");
  // The continue action is an icon at the end of the paused notice.
  expect(button("继续")!.textContent).toBe("");
  expect(button("继续")!.closest(".chat-status")?.textContent).toContain(
    "回答已暂停",
  );
  await act(async () => {
    button("继续")!.click();
    await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  });
  expect(continueRun).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledOnce();
  expect(regenerate).not.toHaveBeenCalled();
  expect(host.textContent).toContain("continued successfully");
  expect(host.textContent).not.toContain("unfinished");
  expect(host.querySelectorAll(".chat-question")).toHaveLength(1);
});

it("replaces continue with regenerate and preserves a binding rejection message", async () => {
  const { RequestError } = await import("@neoread/api");
  const run: import("@neoread/core").ChatRun = {
    id: "run",
    documentId: "doc",
    sessionId: "session",
    userMessageId: "question",
    provider: "api",
    status: "failed",
    resumable: true,
    startedAt: "now",
  };
  session = new ChatSession({
    messages: async () => [
      {
        id: "question",
        documentId: "doc",
        role: "user",
        content: "question",
        createdAt: "now",
      },
    ],
    latestRun: async () => run,
    stream: vi.fn(),
    resume: async (_run, _signal, emit) => {
      emit({ event: "error", data: { error: "502" } });
    },
    continueRun: async () => {
      throw new RequestError(
        "文档已更新，请重新生成。",
        undefined,
        undefined,
        409,
      );
    },
  });
  await session.load();
  await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  await act(async () =>
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    ),
  );
  expect(button("继续")).toBeDefined();
  await act(async () => {
    button("继续")!.click();
    await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  });
  expect(button("继续")).toBeUndefined();
  expect(button("重新生成")).toBeDefined();
  expect(host.textContent).toContain("文档已更新，请重新生成。");
  expect(host.textContent).not.toContain("可从已保存的进度继续");
});

it.each(["doc", ""])(
  "keeps partial output without retry or a run time line for a user-stopped chat (%j), including after reopening",
  async (documentId) => {
    const startedAt = new Date(2026, 11, 7, 15, 29, 58).toISOString();
    const finishedAt = new Date(2026, 11, 7, 15, 37, 57).toISOString();
    let acknowledge!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    let history: Message[] = [];
    let run: ChatRun | undefined;
    let finish!: () => void;
    const io = {
      messages: async () => history,
      latestRun: async () => run,
      stream: async (_id, input, _signal, emit) => {
        history = [{
          id: input.userMessageId!,
          documentId,
          role: "user",
          content: input.prompt,
          createdAt: "now",
        }];
        run = {
          id: "stopped-run",
          documentId,
          sessionId: "session",
          userMessageId: input.userMessageId!,
          provider: "api",
          status: "running",
          startedAt,
        };
        if (documentId)
          emit({ event: "delta", data: { text: "保留已收到的内容" } });
        emit({
          event: "activity",
          data: { phase: "reading", message: "正在查询材料" },
        });
        await new Promise<void>((resolve) => { finish = resolve; });
      },
      resume: vi.fn(),
      continueRun: vi.fn(),
      cancel: async () => {
        // The SSE disconnect is visible before the server acknowledges the stop.
        finish();
        await cancelled;
        const [storedQuestion] = history;
        if (!storedQuestion || !run) throw new Error("Missing the running turn");
        run = {
          ...run,
          status: "cancelled",
          finishedAt,
          resumable: true,
          error: "已停止，可重新生成。",
        };
        history = [
          {
            ...storedQuestion,
            chatRun: {
              ...run,
              stoppedOutput: {
                content: "保留已收到的内容",
                reasoning: "已核对原文",
                tools: [
                  {
                    id: "read",
                    kind: "tool",
                    tool: "workspace_read",
                    title: "读取文件",
                    target: "notes.txt",
                    status: "cancelled",
                    startedAt,
                  },
                ],
                workTimeline: [{ kind: "tool", toolId: "read" }],
              },
            },
          },
        ];
      },
    } satisfies ChatTransport;
    const render = () =>
      root.render(
        <AssistantPanel
          session={session}
          empty={null}
          extras={() => null}
          references={() => null}
          onRegenerate={() => {}}
        />,
      );
    const assertNoRecovery = () => {
      for (const label of ["继续", "重新生成", "恢复回答", "重新连接"])
        expect(button(label)).toBeUndefined();
      expect(host.textContent).not.toMatch(/已停止|回答已暂停|正在查询材料/);
      // Settled turns show no completion time and duration line.
      expect(host.textContent).not.toContain("2026-12-07 15:37:57");
      expect(host.textContent).not.toContain("Δ");
    };
    session = new ChatSession(io);
    await session.load();
    let sending!: Promise<void>;
    await act(async () => {
      render();
      sending = session.send({ ...question, focusedDocumentId: documentId });
    });
    expect(host.textContent).toContain("正在查询材料");
    await act(async () => {
      session.cancel();
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain("Δ");
    expect(session.getSnapshot().busy).toBe(true);
    await act(async () => {
      acknowledge();
      await sending;
    });
    assertNoRecovery();
    const partial = () => {
      const rows = Array.from(
        host.querySelectorAll(".chat-message.assistant"),
      ).filter((row) => row.textContent.includes("保留已收到的内容"));
      expect(rows).toHaveLength(1);
      const [row] = rows;
      if (!row) throw new Error("Missing the stopped answer");
      return row;
    };
    const stoppedAnswer = partial();
    if (documentId) expect(stoppedAnswer.textContent).not.toContain("已核对原文");

    session.dispose();
    run = undefined; // Reopening gets this older run only from the original question.
    session = new ChatSession(io);
    await act(async () => {
      await session.load();
      render();
    });
    expect(host.textContent).toContain(question.prompt);
    assertNoRecovery();
    const reopenedAnswer = partial();
    expect(reopenedAnswer.hasAttribute("data-message-id")).toBe(false);
    expect(reopenedAnswer.textContent).toContain("已核对原文");
    expect(reopenedAnswer.textContent).toContain("notes.txt");
    expect(io.resume).not.toHaveBeenCalled();
  },
);

it("inserts a plain user bubble between streamed answer segments at send time", async () => {
  let emit!: Parameters<ChatTransport["stream"]>[3];
  // The test target is ES2022; keep the stream open until the final event.
  let finish!: () => void;
  let history: Message[] = [];
  let run!: ChatRun;
  let instruction!: NonNullable<ChatRun["instructions"]>[number];
  const startedAt = "2026-12-07T07:29:58Z";
  session = new ChatSession({
    messages: async () => history,
    stream: async (_id, input, _signal, onEvent, accepted) => {
      run = {
        id: "active-run",
        userMessageId: input.userMessageId!,
        provider: "codex",
        status: "running",
        documentId: "",
        sessionId: "session",
        startedAt,
      };
      history = [
        {
          id: run.userMessageId,
          sessionId: run.sessionId,
          documentId: "",
          role: "user",
          content: input.prompt,
          createdAt: startedAt,
        },
      ];
      accepted(run);
      emit = onEvent;
      emit({ event: "delta", data: { text: "回答上半段。" } });
      emit({
        event: "activity",
        data: { phase: "reading", message: "正在核对原文" },
      });
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    steer: async (_run, input) => {
      instruction = { ...input, status: "queued", createdAt: "2026-12-07T07:30:04Z" };
      emit({ event: "run_instruction", data: instruction });
      return instruction;
    },
  }, "session");
  await session.load();
  let sending!: Promise<void>;
  await act(async () => {
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    );
    sending = session.send({ ...question, focusedDocumentId: undefined });
  });
  const assistant = host.querySelector(".chat-message.assistant");
  expect(assistant?.textContent).toContain("回答上半段。");

  await act(async () => session.sendInstruction("补上引用"));
  const users = () => Array.from(host.querySelectorAll(".chat-message.user"));
  expect(
    users().map((row) => row.querySelector(".chat-question")?.textContent),
  ).toEqual([question.prompt, "补上引用"]);
  const [original, supplement] = users();
  if (!original || !supplement)
    throw new Error("Missing the question or supplement");
  expect(supplement.querySelector(".chat-user-bubble")?.textContent).toBe("补上引用");
  expect(supplement.querySelector("time")?.dateTime).toBe("2026-12-07T07:30:04.000Z");
  expect(original.querySelector("time")?.textContent).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () => {
    original.querySelector<HTMLButtonElement>('[aria-label="复制消息"]')?.click();
    supplement.querySelector<HTMLButtonElement>('[aria-label="复制消息"]')?.click();
  });
  expect(writeText.mock.calls).toEqual([[question.prompt], ["补上引用"]]);
  expect(supplement.previousElementSibling?.textContent).toContain("回答上半段。");
  expect(supplement.nextElementSibling).toBe(assistant);

  await act(async () => {
    emit({ event: "delta", data: { text: "回答下半段。" } });
    instruction = { ...instruction, status: "applied" };
    emit({ event: "run_instruction", data: instruction });
  });
  expect(users()[1]).toBe(supplement);
  expect(supplement.querySelector(".chat-user-bubble")?.textContent).toBe("补上引用");
  expect(assistant?.textContent).toContain("回答下半段。");
  expect(assistant?.textContent).not.toContain("回答上半段。");

  await act(async () => {
    const finishedAt = "2026-12-07T07:30:12Z";
    const [storedQuestion] = history;
    if (!storedQuestion) throw new Error("Missing the original question");
    history = [
      {
        ...storedQuestion,
        chatRun: {
          ...run,
          status: "completed",
          finishedAt,
          instructions: [instruction],
        },
      },
      {
        id: "saved-answer",
        sessionId: run.sessionId,
        documentId: "",
        role: "assistant",
        content: "回答上半段。回答下半段。",
        createdAt: finishedAt,
      },
    ];
    emit({ event: "done", data: { ok: true } });
    finish();
    await sending;
  });
  expect(users()[1]).toBe(supplement);
  expect(supplement.previousElementSibling?.textContent).toContain("回答上半段。");
  expect(supplement.nextElementSibling?.textContent).toContain("回答下半段。");
  expect(supplement.querySelector("time")?.dateTime).toBe("2026-12-07T07:30:04.000Z");
});

it("replays old Workbench output around multiple plain user supplements", async () => {
  const startedAt = new Date(2026, 11, 7, 15, 29, 58).toISOString();
  const finishedAt = new Date(2026, 11, 7, 15, 37, 57).toISOString();
  const first: ChatRunInstruction = {
    id: "applied",
    text: "加入引用",
    status: "applied",
  };
  const second: ChatRunInstruction = {
    id: "missed",
    text: "按主题分组",
    status: "not-applied",
  };
  const run: ChatRun = {
    id: "previous-run",
    sessionId: "session",
    documentId: "",
    userMessageId: "first",
    provider: "api",
    status: "completed",
    startedAt,
    finishedAt,
    instructions: [first, second],
  };
  const message = (
    id: string,
    role: Message["role"],
    content: string,
  ): Message => ({
    id,
    sessionId: run.sessionId,
    documentId: "",
    role,
    content,
    createdAt: finishedAt,
  });
  session = new ChatSession({
    messages: async () => [
      { ...message("first", "user", "第一个问题"), chatRun: run },
      {
        ...message("first-answer", "assistant", "第一轮回答"),
        workTimeline: [
          { kind: "reasoning", text: "补充前的思考" },
          { kind: "commentary", text: "追加前的工作草稿" },
          { kind: "reasoning", text: "补充后的思考继续推进" },
        ],
      },
      message("second", "user", "第二个问题"),
      message("second-answer", "assistant", "第二轮回答"),
    ],
    stream: vi.fn(),
    replay: async (_run, _signal, emit) => {
      emit({ event: "status", data: { status: "reading", workTimeline: [] } });
      emit({ event: "reasoning", data: { text: "补充前的思考" } });
      emit({ event: "draft", data: { text: "追加前的工作草稿", reset: false } });
      emit({ event: "run_instruction", data: { ...first, status: "queued" } });
      emit({ event: "draft", data: { text: "", reset: true, keep: true } });
      emit({ event: "run_instruction", data: first });
      emit({ event: "reasoning", data: { text: "补充后的思考" } });
      emit({ event: "run_instruction", data: { ...second, status: "queued" } });
      emit({ event: "reasoning", data: { text: "继续推进" } });
      emit({ event: "run_instruction", data: second });
      emit({ event: "delta", data: { text: "第一轮回答" } });
      emit({ event: "done", data: { ok: true } });
    },
  }, run.sessionId);
  await act(async () => {
    await session.load();
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    );
  });
  const original = host.querySelector('[data-message-id="first"]');
  expect(original?.textContent).not.toMatch(/加入引用|按主题分组/);
  const firstAnswer = host.querySelector('[data-message-id="first-answer"]');
  const rows = Array.from(host.querySelectorAll(".chat-message"));
  expect(rows.slice(0, 6).map((row) => row.classList.contains("user")))
    .toEqual([true, false, true, false, true, false]);
  expect(rows[1]?.textContent).toContain("补充前的思考");
  expect(rows[1]?.textContent).toContain("追加前的工作草稿");
  expect(rows[2]?.textContent).toBe("加入引用");
  expect(rows[2]?.querySelector("time")).toBeNull();
  expect(rows[3]?.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
  expect(rows[3]?.textContent).toContain("补充后的思考");
  expect(rows[4]?.textContent).toBe("按主题分组");
  expect(rows[5]).toBe(firstAnswer);
  expect(firstAnswer?.textContent).toContain("继续推进");
  expect(firstAnswer?.textContent).not.toContain("补充后的思考");
  // The answer shows its finish time as "3:37 PM", without date or duration.
  const time = firstAnswer?.querySelector("time");
  expect(time?.dateTime).toBe(finishedAt);
  expect(time?.textContent).toBe("3:37 PM");
  expect(host.textContent).not.toContain("Δ");
});

it("shows inherited instructions before the saved fork answer without resuming the source run", async () => {
  const createdAt = "2026-12-07T15:29:58.000Z";
  const sessionId = "fork";
  session = new ChatSession({
    messages: async () => [
      {
        id: "copied-question",
        sessionId,
        documentId: "",
        role: "user",
        content: "原始问题",
        createdAt,
        appliedInstructions: [
          { id: "first", text: "加入引用", status: "applied", createdAt },
          { id: "second", text: "按主题分组", status: "applied" },
        ],
      },
      {
        id: "copied-answer",
        sessionId,
        documentId: "",
        role: "assistant",
        content: "保存的完整回答",
        createdAt,
        workTimeline: [{ kind: "reasoning", text: "已核对原文" }],
      },
    ],
    stream: vi.fn(),
  }, sessionId);
  await act(async () => {
    await session.load();
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    );
  });

  const rows = Array.from(host.querySelectorAll(".chat-message"));
  expect(
    rows.map((row) => row.querySelector(".chat-question")?.textContent),
  ).toEqual(["原始问题", "加入引用", "按主题分组", undefined]);
  expect(rows[1]?.querySelector("time")?.dateTime).toBe(createdAt);
  expect(rows[3]?.getAttribute("data-message-id")).toBe("copied-answer");
  expect(rows[3]?.textContent).toContain("保存的完整回答");
  for (const label of ["继续", "重新生成", "恢复回答", "重新连接"])
    expect(button(label)).toBeUndefined();
});

it("shows each older stopped turn's output without overriding a saved answer", async () => {
  const startedAt = "2026-12-07T15:29:58Z";
  const finishedAt = "2026-12-07T15:37:57Z";
  const sessionId = "session";
  const instruction = {
    id: "stop-after-steering",
    text: "停止这项检查",
    status: "not-applied",
  } as const;
  const stopped = (id: string, content: string): Message => ({
    id,
    sessionId,
    documentId: "",
    role: "user",
    content: `Question ${id}`,
    createdAt: startedAt,
    chatRun: {
      id: `run-${id}`,
      sessionId,
      documentId: "",
      userMessageId: id,
      provider: "api",
      status: "cancelled",
      startedAt,
      finishedAt,
      instructions: id === "second" ? [instruction] : undefined,
      stoppedOutput: { content },
    },
  });
  session = new ChatSession({
    messages: async () => [
      stopped("first", "First partial answer"),
      stopped("second", "Second partial answer, final fragment"),
      stopped("third", "Superseded partial answer"),
      {
        id: "saved",
        sessionId,
        documentId: "",
        role: "assistant",
        content: "Actual saved answer",
        createdAt: finishedAt,
      },
    ],
    stream: vi.fn(),
    replay: async (_run, _signal, emit) => {
      emit({ event: "delta", data: { text: "Second partial answer" } });
      emit({ event: "run_instruction", data: { ...instruction, status: "queued" } });
      emit({ event: "delta", data: { text: ", final fragment" } });
      emit({ event: "run_instruction", data: instruction });
      emit({ event: "error", data: { error: "已停止" } });
      throw new Error("已停止");
    },
  }, sessionId);

  await act(async () => {
    await session.load();
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    );
  });

  const first = host.querySelector('[data-message-id="first"] + .assistant');
  const second = host.querySelector('[data-message-id="second"] + .assistant');
  const saved = host.querySelector(
    '[data-message-id="third"] + [data-message-id="saved"]',
  );
  expect(first?.textContent).toContain("First partial answer");
  expect(second?.textContent).toContain("Second partial answer");
  expect(second?.nextElementSibling?.textContent).toBe("停止这项检查");
  expect(second?.nextElementSibling?.nextElementSibling?.textContent)
    .toContain(", final fragment");
  expect(saved?.textContent).toContain("Actual saved answer");
  expect(host.textContent).not.toContain("Superseded partial answer");
});

it("adds no empty answer row for a settled turn without output", async () => {
  const startedAt = "2026-12-07T15:29:58Z";
  const finishedAt = "2026-12-07T15:37:57Z";
  session = new ChatSession({
    messages: async () => [
      {
        id: "question",
        sessionId: "session",
        documentId: "",
        role: "user",
        content: "Question",
        createdAt: startedAt,
        chatRun: {
          id: "run",
          sessionId: "session",
          documentId: "",
          userMessageId: "question",
          provider: "api",
          status: "completed",
          startedAt,
          finishedAt,
        },
      },
      {
        id: "later",
        sessionId: "session",
        documentId: "",
        role: "user",
        content: "Later question",
        createdAt: finishedAt,
      },
      {
        id: "later-answer",
        sessionId: "session",
        documentId: "",
        role: "assistant",
        content: "Later answer",
        createdAt: finishedAt,
      },
    ],
    stream: vi.fn(),
  }, "session");
  await act(async () => {
    await session.load();
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    );
  });
  // The earlier settled turn left no answer; only the later answer renders.
  const rows = Array.from(host.querySelectorAll(".chat-message"));
  expect(rows.map((row) => row.getAttribute("data-message-id"))).toEqual([
    "question",
    "later",
    "later-answer",
  ]);
});

it("toggles saved input and output per answer without inventing missing usage", async () => {
  const previous = useReaderStore.getState().theme;
  const answer = (id: string, totalTokens?: number): Message => ({
    id,
    documentId: "doc",
    role: "assistant",
    content: id,
    createdAt: "2026-12-01T10:00:00Z",
    usage: totalTokens
      ? {
          inputTokens: totalTokens - 5,
          outputTokens: 5,
          totalTokens,
          cachedInputTokens: 10,
          cacheWriteInputTokens: null,
          reasoningOutputTokens: null,
        }
      : undefined,
  });
  session = new ChatSession({
    messages: async () => [
      answer("one", 123),
      answer("old"),
      answer("two", 456),
    ],
    stream: vi.fn(),
  });
  await session.load();
  const footer = (id: string) =>
    host.querySelector(`[data-message-id="${id}"] .chat-message-actions`)!;
  try {
    await act(async () =>
      root.render(
        <AssistantPanel
          session={session}
          empty={null}
          extras={() => null}
          references={() => null}
          onRegenerate={() => {}}
        />,
      ),
    );
    expect(footer("one").querySelector('[role="img"]')).toBeNull();
    const setUsage = (showAgentTokenUsage: boolean) =>
      act(async () =>
        useReaderStore.getState().setTheme({ showAgentTokenUsage }),
      );
    await setUsage(true);
    expect(
      footer("one").querySelector('[role="img"]')?.getAttribute("aria-label"),
    ).toContain("非缓存输入 108 · 输出 5 · 缓存读取 10");
    expect(
      footer("two").querySelector('[role="img"]')?.getAttribute("aria-label"),
    ).toContain("非缓存输入 441 · 输出 5 · 缓存读取 10");
    expect(footer("old").textContent).toBe(
      footer("old").querySelector("time")!.textContent,
    );
    await setUsage(false);
    expect(footer("two").querySelector('[role="img"]')).toBeNull();
    expect(footer("one").textContent).toBe(
      footer("one").querySelector("time")!.textContent,
    );
  } finally {
    await act(async () => useReaderStore.setState({ theme: previous }));
  }
});

it("shows old and new questions' and answers' times in one format", async () => {
  const startedAt = new Date(2026, 11, 7, 15, 29, 58).toISOString();
  const finishedAt = new Date(2026, 11, 7, 15, 42, 7).toISOString();
  const oldAnswerAt = new Date(2026, 11, 6, 9, 5, 0).toISOString();
  const message = (
    id: string,
    role: Message["role"],
    content: string,
    createdAt: string,
    extra: Partial<Message> = {},
  ): Message => ({
    id,
    sessionId: "session",
    documentId: "",
    role,
    content,
    createdAt,
    ...extra,
  });
  session = new ChatSession({
    messages: async () => [
      // Saved before answers recorded their run.
      message("old", "user", "Old question", oldAnswerAt),
      message("old-answer", "assistant", "Old answer", oldAnswerAt),
      message("new", "user", "New question", startedAt, {
        chatRun: {
          id: "run",
          sessionId: "session",
          documentId: "",
          userMessageId: "new",
          provider: "api",
          status: "completed",
          startedAt,
          finishedAt,
        },
      }),
      message("new-answer", "assistant", "New answer", finishedAt),
    ],
    stream: vi.fn(),
  }, "session");
  await act(async () => {
    await session.load();
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    );
  });
  const time = (id: string) => {
    const actions = host.querySelector(
      `[data-message-id="${id}"] .chat-message-actions`,
    );
    const copy = actions?.querySelector(".chat-copy-button");
    const stamp = actions?.querySelector("time");
    // The time sits after the copy button.
    expect(
      copy && stamp && copy.compareDocumentPosition(stamp) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    return stamp?.textContent;
  };
  expect(time("old-answer")).toBe("9:05 AM");
  expect(time("new-answer")).toBe("3:42 PM");
  // Questions use the same 12-hour time, shown before their copy button.
  const questionTime = (id: string) =>
    host.querySelector(`[data-message-id="${id}"] .chat-message-actions time`)
      ?.textContent;
  expect(questionTime("old")).toBe("9:05 AM");
  expect(questionTime("new")).toBe("3:29 PM");
  expect(host.textContent).not.toMatch(/Δ|2026-12-0/);
});

it("keeps pre-steering expanded reasoning open and collapses post-steering reasoning on run_instruction split", async () => {
  let emit!: Parameters<ChatTransport["stream"]>[3];
  let finish!: () => void;
  session = new ChatSession(
    {
      messages: async () => [],
      stream: async (_id, input, _signal, onEvent, accepted) => {
        accepted?.({
          id: "run-steer-trace",
          sessionId: "session-steer-trace",
          documentId: "",
          userMessageId: input.userMessageId!,
          provider: "api",
          status: "running",
          startedAt: "2026-12-28T00:00:00Z",
        });
        emit = onEvent;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      steer: async (_run, input) => ({
        ...input,
        status: "queued",
        createdAt: "2026-12-28T00:00:05Z",
      }),
    },
    "session-steer-trace",
  );
  await session.load();
  await act(async () => {
    root.render(
      <AssistantPanel
        session={session}
        empty={null}
        extras={() => null}
        references={() => null}
        onRegenerate={() => {}}
      />,
    );
  });

  let pendingSend!: Promise<void>;
  await act(async () => {
    pendingSend = session.send({
      ...question,
      focusedDocumentId: undefined,
      prompt: "帮我检查论文结构",
    });
    await Promise.resolve();
  });

  await act(async () => {
    emit({ event: "status", data: { status: "reading", workTimeline: [] } });
    emit({ event: "reasoning", data: { text: "插话前的第一段推理。" } });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

  const beforeBtn = host.querySelector<HTMLButtonElement>(
    "[data-work-kind=reasoning] button",
  )!;
  expect(beforeBtn.getAttribute("aria-expanded")).toBe("false");
  await act(async () => beforeBtn.click());
  expect(beforeBtn.getAttribute("aria-expanded")).toBe("true");
  const beforeScroll = host.querySelector<HTMLElement>(
    "[data-work-kind=reasoning] .overflow-y-auto",
  )!;
  beforeScroll.scrollTop = 58;
  beforeScroll.dispatchEvent(new Event("scroll"));

  // Apply a steering instruction and stream new reasoning after the split.
  await act(async () => {
    const inst = {
      id: "inst-1",
      text: "顺便核对附录公式",
      status: "queued" as const,
      createdAt: "2026-12-28T00:00:05Z",
    };
    emit({ event: "run_instruction", data: inst });
    emit({
      event: "run_instruction",
      data: { ...inst, status: "applied" },
    });
    emit({ event: "reasoning", data: { text: "插话后的第二段新推理。" } });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

  const reasoningBlocks = host.querySelectorAll("[data-work-kind=reasoning]");
  expect(reasoningBlocks).toHaveLength(2);
  // Pre-steering reasoning moved into pieces[0] and keeps both expanded state and scrollTop.
  expect(
    reasoningBlocks[0]!.querySelector("button")!.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    reasoningBlocks[0]!.querySelector<HTMLElement>(".overflow-y-auto")!
      .scrollTop,
  ).toBe(58);
  // Post-steering reasoning in the tail starts cleanly collapsed at scrollTop 0.
  expect(
    reasoningBlocks[1]!.querySelector("button")!.getAttribute("aria-expanded"),
  ).toBe("false");
  expect(
    reasoningBlocks[1]!.querySelector<HTMLElement>(".overflow-y-auto")!
      .scrollTop,
  ).toBe(0);

  await act(async () => {
    finish();
    await pendingSend;
  });
});
