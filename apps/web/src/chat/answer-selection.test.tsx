// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReaderSelection } from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import {
  extractAssistantSelection,
  formatDiagramQuote,
  formatPromptWithAnswerQuote,
  mergeLiveReaderQuote,
  parseDiagramQuote,
} from "./answer-selection";
import { AssistantPanel } from "./AssistantPanel";
import { ChatComposer } from "./ChatComposer";
import type { ChatDraft } from "./chat-draft";
import { ChatSession } from "./chat-session";

vi.mock("./MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => (
    <div>
      <p>{content}</p>
      <span data-tex="E = mc^2">E = mc²</span>
    </div>
  ),
}));
vi.mock("./custom-prompts", () => ({
  useCustomPrompts: () => ({ prompts: [], loading: false }),
}));
vi.mock("../ModelSelector", () => ({ ModelSelector: () => null }));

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
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  window.getSelection()?.removeAllRanges();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("formats quoted assistant text as a Markdown blockquote before the question", () => {
  expect(formatPromptWithAnswerQuote("展开讲讲", undefined)).toBe("展开讲讲");
  expect(formatPromptWithAnswerQuote("展开讲讲", "  第一行\n\n第二行  ")).toBe(
    "> 第一行\n>\n> 第二行\n\n展开讲讲",
  );
});

it("merges the live reader selection without duplicating an already pinned quote", () => {
  const first: ReaderSelection = {
    text: "Scaled Dot-Product Attention",
    location: { type: "pdf", page: 4 },
  };
  const second: ReaderSelection = {
    text: "Multi-Head Attention",
    location: { type: "pdf", page: 5 },
  };
  expect(mergeLiveReaderQuote([first], first)).toEqual([first]);
  expect(mergeLiveReaderQuote([first], second)).toEqual([first, second]);
  expect(mergeLiveReaderQuote([first], null)).toEqual([first]);
});

it("extracts plain prose and TeX formulas only from assistant answer bodies", () => {
  host.innerHTML = `
    <div class="chat-messages">
      <div class="chat-message user">
        <div class="chat-question">用户提问</div>
      </div>
      <div class="chat-message assistant">
        <div class="chat-answer-body">
          <p>注意力机制使用 <span data-tex="\\sqrt{d_k}">√dk</span> 缩放点积。</p>
          <div class="markdown-code markdown-mermaid">
            <div class="mermaid-diagram"><span>Encoder</span></div>
          </div>
        </div>
        <div class="answer-actions"><button type="button">复制回答</button></div>
      </div>
    </div>
  `;
  const messages = host.querySelector<HTMLElement>(".chat-messages")!;
  const sel = window.getSelection()!;

  // Selecting user message text is ignored.
  const userText = host.querySelector(".chat-question")!.firstChild!;
  const userRange = document.createRange();
  userRange.setStart(userText, 0);
  userRange.setEnd(userText, 4);
  sel.removeAllRanges();
  sel.addRange(userRange);
  expect(extractAssistantSelection(messages, sel)).toBeNull();

  // Selecting inside an assistant answer with a KaTeX formula recovers TeX.
  const para = host.querySelector(".chat-answer-body p")!;
  const range = document.createRange();
  range.setStart(para.firstChild!, 0);
  range.setEnd(para.lastChild!, para.lastChild!.textContent!.length);
  sel.removeAllRanges();
  sel.addRange(range);
  expect(extractAssistantSelection(messages, sel)).toBe(
    "注意力机制使用 $\\sqrt{d_k}$ 缩放点积。",
  );

  // Selecting inside an action button is ignored.
  const buttonText = host.querySelector(".answer-actions button")!.firstChild!;
  const btnRange = document.createRange();
  btnRange.setStart(buttonText, 0);
  btnRange.setEnd(buttonText, 4);
  sel.removeAllRanges();
  sel.addRange(btnRange);
  expect(extractAssistantSelection(messages, sel)).toBeNull();

  // Selecting text inside a rendered Mermaid/SVG diagram is ignored (use the toolbar Quote button instead).
  const diagramText = host.querySelector(".mermaid-diagram span")!.firstChild!;
  const diagramRange = document.createRange();
  diagramRange.setStart(diagramText, 0);
  diagramRange.setEnd(diagramText, 7);
  sel.removeAllRanges();
  sel.addRange(diagramRange);
  expect(extractAssistantSelection(messages, sel)).toBeNull();
});

it("auto-quotes selected assistant text into ChatComposer and keeps it when focusing the input", async () => {
  const session = new ChatSession({
    messages: async () => [
      { id: "u1", documentId: "doc-1", role: "user", content: "讲讲注意力", createdAt: "" },
      { id: "a1", documentId: "doc-1", role: "assistant", content: "点积需要除以维度平方根来稳定梯度。", createdAt: "" },
    ],
    stream: async () => {},
  });
  await session.load();

  function Thread() {
    const [draft, setDraft] = useState<ChatDraft>({ prompt: "" });
    return (
      <TooltipProvider>
        <AssistantPanel
          session={session}
          empty={null}
          extras={() => null}
          references={() => null}
          onRegenerate={() => {}}
          onSelectAnswer={(answerQuote) =>
            setDraft((prev) => ({
              ...prev,
              answerQuote: answerQuote ?? undefined,
            }))
          }
        />
        <ChatComposer
          documents={[]}
          draft={draft}
          onChange={setDraft}
          canSend={true}
          busy={false}
          onSend={() => {}}
          onNew={() => {}}
          onExit={() => {}}
          onRefresh={async () => {}}
          onSettings={() => {}}
        />
      </TooltipProvider>
    );
  }

  await act(async () => root.render(<Thread />));

  const answerParagraph = host.querySelector(".chat-answer-body p")!;
  const range = document.createRange();
  range.setStart(answerParagraph.firstChild!, 0);
  range.setEnd(answerParagraph.firstChild!, 10);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  await act(async () => {
    answerParagraph.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });

  const liveChip = host.querySelector('[data-live-quote="answer"]');
  expect(liveChip?.textContent).toContain("引用回答");
  expect(liveChip?.textContent).toContain("点积需要除以维度平方");

  // Focusing the textarea collapses DOM selection, but keeps the answer quote intact.
  const textarea = host.querySelector("textarea")!;
  await act(async () => {
    sel.removeAllRanges();
    textarea.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    textarea.focus();
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  expect(host.querySelector('[data-live-quote="answer"]')).not.toBeNull();

  // Clicking the chip remove button clears it.
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="移除回答引用"]')!.click();
  });
  expect(host.querySelector('[data-live-quote="answer"]')).toBeNull();
});

it("formats and renders quoted Mermaid and SVG diagrams cleanly in ChatComposer", async () => {
  const mermaidQuote = formatDiagramQuote(
    "mermaid",
    "flowchart LR\n  A[Input] --> B[Encoder]\n",
  );
  expect(mermaidQuote).toBe("```mermaid\nflowchart LR\n  A[Input] --> B[Encoder]\n```");
  expect(parseDiagramQuote(mermaidQuote)).toEqual({
    language: "mermaid",
    preview: "flowchart LR · A[Input] --> B[Encoder]",
  });
  expect(parseDiagramQuote("普通回答摘录")).toBeNull();

  const onChange = vi.fn<(draft: ChatDraft) => void>();
  await act(async () =>
    root.render(
      <TooltipProvider>
        <ChatComposer
          documents={[]}
          draft={{ prompt: "", answerQuote: mermaidQuote }}
          onChange={onChange}
          canSend={true}
          busy={false}
          onSend={() => {}}
          onNew={() => {}}
          onExit={() => {}}
          onRefresh={async () => {}}
          onSettings={() => {}}
        />
      </TooltipProvider>,
    ),
  );
  const chip = host.querySelector('[data-live-quote="answer"]');
  expect(chip?.textContent).toContain("引用 Mermaid 图表");
  expect(chip?.textContent).toContain("flowchart LR · A[Input] --> B[Encoder]");
  expect(chip?.textContent).not.toContain("```mermaid");
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="移除回答引用"]')!.click();
  });
  expect(onChange).toHaveBeenCalledWith({ prompt: "", answerQuote: undefined });
});
