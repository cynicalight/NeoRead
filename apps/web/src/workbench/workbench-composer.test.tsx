// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { ChatComposer } from "../chat/ChatComposer";
import type { ChatDraft } from "../chat/chat-draft";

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
