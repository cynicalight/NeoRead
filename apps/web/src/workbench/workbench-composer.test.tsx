// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { ChatComposer } from "../chat/ChatComposer";
import type { ChatDraft } from "../chat/chat-draft";

vi.mock("@neoread/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@neoread/api")>()),
  api: {
    skills: vi.fn(),
    saveSkill: vi.fn(),
  },
}));

vi.mock("../chat/custom-prompts", () => ({
  useCustomPrompts: () => ({ prompts: [], loading: false }),
}));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("fills the shown suggestion on Tab without changing the selected skill", async () => {
  const onChange = vi.fn<(draft: ChatDraft) => void>();
  await act(async () =>
    root.render(
      <TooltipProvider>
        <ChatComposer
          documents={[]}
          onNew={() => {}}
          onExit={() => {}}
          onRefresh={async () => {}}
          draft={{ prompt: "", skill: "review" }}
          onChange={onChange}
          canSend={false}
          busy={false}
          onSend={() => {}}
          onSettings={() => {}}
          placeholder="输入"
          suggestions={[{ title: "总结最近导入的论文" }]}
          modelOutside
        />
      </TooltipProvider>,
    ),
  );
  const prompt = host.querySelector("textarea")!;
  await act(async () =>
    prompt.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    ),
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    prompt: "总结最近导入的论文",
    skill: "review",
  });
});

it("lets the user pick a skill from the composer footer pill", async () => {
  vi.mocked(api.skills).mockResolvedValue([
    { name: "deep-research", description: "文献综述与多角度交叉核验", source: "agents" },
  ]);
  const onChange = vi.fn<(draft: ChatDraft) => void>();
  await act(async () =>
    root.render(
      <TooltipProvider>
        <ChatComposer
          documents={[]}
          onNew={() => {}}
          onExit={() => {}}
          onRefresh={async () => {}}
          draft={{ prompt: "整理进展" }}
          onChange={onChange}
          canSend={true}
          busy={false}
          onSend={() => {}}
          onSettings={() => {}}
          placeholder="输入"
          modelOutside
        />
      </TooltipProvider>,
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="选择技能"]')!.click(),
  );
  const option = document.querySelector<HTMLButtonElement>(
    '[role="group"][aria-label="可用技能"] button',
  )!;
  expect(option.textContent).toContain("deep-research");
  expect(option.textContent).toContain("文献综述与多角度交叉核验");
  await act(async () => option.click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    prompt: "整理进展",
    skill: "deep-research",
  });
});
