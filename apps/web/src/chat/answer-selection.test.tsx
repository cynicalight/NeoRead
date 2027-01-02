// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReaderSelection } from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import {
  extractAssistantSelection,
  formatDiagramQuote,
  formatInstructionWithQuotes,
  formatPromptWithAnswerQuote,
  mergeLiveReaderQuote,
  parseDiagramQuote,
} from "./answer-selection";
import { AssistantPanel } from "./AssistantPanel";
import { ChatComposer } from "./ChatComposer";
import type { ChatDraft } from "./chat-draft";
import { clearSentInstruction } from "./send-turn";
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

  // Normal send with a 3,000-CJK quote + 2,500-CJK question stays under the server's 16,000-byte prompt limit.
  const longQuestion = "问".repeat(2500);
  const longQuote = "引".repeat(3000);
  const normalPrompt = formatPromptWithAnswerQuote(longQuestion, longQuote);
  expect(new TextEncoder().encode(normalPrompt).length).toBeLessThanOrEqual(
    15_500,
  );
  expect(normalPrompt.endsWith(`\n\n${longQuestion}`)).toBe(true);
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

  // Triple-click or gutter drag spilling onto the outer assistant wrapper still extracts the answer text cleanly.
  const assistantRow = host.querySelector(".chat-message.assistant")!;
  const spillRange = document.createRange();
  spillRange.setStart(assistantRow, 0);
  spillRange.setEnd(para.firstChild!, 5);
  sel.removeAllRanges();
  sel.addRange(spillRange);
  expect(extractAssistantSelection(messages, sel)).toBe("注意力机制");

  // Spanning two separate assistant answers returns null.
  const secondAnswer = document.createElement("div");
  secondAnswer.className = "chat-message assistant";
  secondAnswer.innerHTML = `<div class="chat-answer-body"><p>第二段回答内容</p></div>`;
  messages.append(secondAnswer);
  const crossRange = document.createRange();
  crossRange.setStart(para.firstChild!, 0);
  crossRange.setEnd(secondAnswer.querySelector("p")!.firstChild!, 4);
  sel.removeAllRanges();
  sel.addRange(crossRange);
  expect(extractAssistantSelection(messages, sel)).toBeNull();
});

it("shows a floating quote bar on assistant selection without polluting ChatComposer until clicked", async () => {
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
    const [, setTick] = useState(0);
    return (
      <TooltipProvider>
        <button type="button" data-testid="rerender" onClick={() => setTick((n) => n + 1)}>
          rerender
        </button>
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

  // Start drag, trigger a parent re-render mid-drag, then release — must still capture selection.
  await act(async () => {
    answerParagraph.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-testid="rerender"]')!.click();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });

  // Plain selection does NOT pollute the main composer (copying stays clean).
  expect(host.querySelector('[data-live-quote="answer"]')).toBeNull();
  const toolbar = host.querySelector('[aria-label="选中回答操作"]');
  expect(toolbar).not.toBeNull();
  const quoteButton = toolbar!.querySelector<HTMLButtonElement>(
    'button[aria-label="加入对话"]',
  );
  expect(quoteButton).not.toBeNull();
  expect(quoteButton!.textContent).toBe("");

  // Clicking the icon button attaches the answer quote to ChatComposer and dismisses the toolbar.
  await act(async () => {
    quoteButton!.click();
  });
  const liveChip = host.querySelector('[data-live-quote="answer"]');
  expect(liveChip?.textContent).toContain("引用回答");
  expect(liveChip?.textContent).toContain("点积需要除以维度平方");
  expect(host.querySelector('[aria-label="选中回答操作"]')).toBeNull();

  // Focusing the textarea keeps the committed answer quote intact.
  const textarea = host.querySelector("textarea")!;
  await act(async () => {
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

it("preserves table cell and row separators for plain-text answer selections", () => {
  const thread = document.createElement("div");
  thread.innerHTML = `
    <div class="chat-message assistant">
      <div class="chat-answer-body">
        <table>
          <thead><tr><th>Metric</th><th>Score</th></tr></thead>
          <tbody>
            <tr><td>10</td><td>20</td></tr>
            <tr><td>30</td><td>40</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
  host.append(thread);

  const cells = thread.querySelectorAll("tbody td");
  const rowRange = document.createRange();
  rowRange.setStart(cells[0]!.firstChild!, 0);
  rowRange.setEnd(cells[1]!.firstChild!, 2);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(rowRange);
  expect(extractAssistantSelection(thread, selection)).toBe("10\t20");

  const tableRange = document.createRange();
  tableRange.selectNodeContents(thread.querySelector("tbody")!);
  selection.removeAllRanges();
  selection.addRange(tableRange);
  expect(extractAssistantSelection(thread, selection)).toBe("10\t20\n30\t40");
});

it("clears sent answerQuote independently when the user edits prompt while an instruction is in flight", () => {
  const sent = { prompt: "展开说明", answerQuote: "已有引用" };
  const edited = clearSentInstruction(
    { prompt: "展开说明并举例", skill: "paper-polish", answerQuote: "已有引用" },
    sent,
  );
  expect(edited).toEqual({
    prompt: "展开说明并举例",
    skill: "paper-polish",
    answerQuote: undefined,
  });

  const replacedQuote = clearSentInstruction(
    { prompt: "展开说明", answerQuote: "新引用" },
    sent,
  );
  expect(replacedQuote).toEqual({
    prompt: "",
    answerQuote: "新引用",
  });
});

it("formats steering instructions with active reader selection and optional answer quote", () => {
  expect(formatInstructionWithQuotes("解释这句话", undefined, undefined)).toBe(
    "解释这句话",
  );
  expect(
    formatInstructionWithQuotes("解释这句话", "Scaled Dot-Product\nAttention"),
  ).toBe("> Scaled Dot-Product\n> Attention\n\n解释这句话");
  expect(
    formatInstructionWithQuotes("对比两者", "原文段落", "回答摘录"),
  ).toBe("> 原文段落\n\n> 回答摘录\n\n对比两者");

  // Two 3,000-CJK quotes exceed 18,000 UTF-8 bytes; steering payload must stay under 16,000 bytes
  // while preserving the user's question verbatim.
  const longReader = "原".repeat(3000);
  const longAnswer = "答".repeat(3000);
  const bounded = formatInstructionWithQuotes("请对比这两段", longReader, longAnswer);
  expect(new TextEncoder().encode(bounded).length).toBeLessThanOrEqual(15_500);
  expect(bounded.endsWith("\n\n请对比这两段")).toBe(true);
  expect(bounded).toContain("> 原");
  expect(bounded).toContain("> 答");
});
