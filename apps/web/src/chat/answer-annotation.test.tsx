// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Message } from "@neoread/core";
import { AssistantPanel } from "./AssistantPanel";
import { ChatSession } from "./chat-session";
import { quotedSelection } from "../annotations";

vi.mock("./MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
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

const message = (
  id: string,
  role: Message["role"],
  content: string,
  extra: Partial<Message> = {},
): Message => ({
  id,
  documentId: "doc",
  role,
  content,
  createdAt: "2026-01-01T00:00:00Z",
  ...extra,
});

it("offers to save only answers to quoted questions, and marks saved ones", async () => {
  session = new ChatSession("doc", {
    messages: async () => [
      message("q1", "user", "What does it mean?", {
        references: [
          {
            kind: "selection",
            text: "quoted passage",
            location: { type: "pdf", page: 2 },
          },
        ],
      }),
      message("a1", "assistant", "It means this."),
      message("q2", "user", "Summarize the page.", {
        references: [
          { kind: "section", text: "page", location: { type: "pdf", page: 2 } },
        ],
      }),
      message("a2", "assistant", "A summary."),
      message("q3", "user", "Plain question"),
      message("a3", "assistant", "Plain answer"),
    ],
    stream: vi.fn(),
  });
  await session.load();
  const onClick = vi.fn();
  const answerAnnotation = vi.fn(
    (question: Message, answer: { id: string; content: string }) =>
      quotedSelection(question)
        ? { saved: false, onClick: () => onClick(question.id, answer) }
        : undefined,
  );
  const render = (saved: boolean) =>
    act(async () =>
      root.render(
        <AssistantPanel
          session={session}
          empty={null}
          extras={() => null}
          references={() => null}
          onRegenerate={() => {}}
          answerAnnotation={(question, answer) => {
            const offer = answerAnnotation(question, answer);
            return offer && { ...offer, saved };
          }}
        />,
      ),
    );
  await render(false);
  const buttons = () =>
    Array.from(host.querySelectorAll<HTMLButtonElement>(".chat-annotate-button"));
  expect(buttons()).toHaveLength(1);
  const answer = buttons()[0]!.closest<HTMLElement>(".chat-message")!;
  expect(answer.dataset.messageId).toBe("a1");
  expect(buttons()[0]!.getAttribute("aria-label")).toBe("记为批注");
  // The note button sits right after copy.
  expect(
    buttons()[0]!.previousElementSibling?.classList.contains("chat-copy-button"),
  ).toBe(true);
  expect(answerAnnotation).not.toHaveBeenCalledWith(
    expect.objectContaining({ role: "assistant" }),
    expect.anything(),
  );

  await act(async () => buttons()[0]!.click());
  expect(onClick).toHaveBeenCalledWith("q1", {
    id: "a1",
    content: "It means this.",
  });

  await render(true);
  expect(buttons()[0]!.getAttribute("aria-label")).toBe("查看批注");
  // Saved or not, the note button is styled exactly like copy.
  const copy = buttons()[0]!.previousElementSibling!;
  const style = (button: Element) =>
    [...button.classList].filter((name) => !name.startsWith("chat-")).join(" ");
  expect(style(buttons()[0]!)).toBe(style(copy));
  expect(buttons()[0]!.getAttribute("data-variant")).toBe(
    copy.getAttribute("data-variant"),
  );
});
